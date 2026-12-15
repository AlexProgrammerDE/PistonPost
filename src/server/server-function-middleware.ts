import { isNotFound, isRedirect } from "@tanstack/react-router"
import { createMiddleware } from "@tanstack/react-start"
import { setResponseHeader, setResponseStatus } from "@tanstack/react-start/server"
import { eq } from "drizzle-orm"
import { DateTime, Effect } from "effect"

import { isBannedUser } from "@/db/account-ban"
import { Database, query, withDatabase } from "@/db/database-service"
import * as schema from "@/db/schema"
import { runEffectBoundary } from "@/lib/effect-boundary"
import { serverFunctionErrorStatus, toServerFunctionClientError } from "@/lib/server-function-error"
import type { AppRequestContext } from "@/server"
import { logError } from "@/server/error-log"
import { runRequestEffect } from "@/server/request-effect"
import { findRequestSession, isActiveAdministrator } from "@/server/request-session"
import {
  forbiddenFailure,
  runPublicServerFunctionChain,
  unauthenticatedFailure,
} from "@/server/server-function-failure"

function getFailureName(cause: unknown) {
  if (cause instanceof Error) return cause.name
  if (typeof cause === "object" && cause !== null) return cause.constructor.name
  return typeof cause
}

export const serverFunctionErrorMiddleware = createMiddleware({ type: "function" })
  .client(({ next }) =>
    // A rejection is a defect here. The boundary rejects with the rebuilt client error, or with
    // the original one.
    runEffectBoundary(
      Effect.promise(() => next()).pipe(
        Effect.catchDefect((error) => Effect.die(toServerFunctionClientError(error) ?? error)),
      ),
    ),
  )
  .server(({ next, serverFnMeta }) =>
    // TanStack Start serializes the plain public error payload, and the client middleware
    // rebuilds the Error.
    runPublicServerFunctionChain(
      next,
      (error, failure) =>
        Effect.sync(() => {
          setResponseStatus(serverFunctionErrorStatus(error))
          if (error.code === "RATE_LIMITED") {
            setResponseHeader("Retry-After", error.retryAfterSeconds.toString())
          }
        }).pipe(
          Effect.andThen(
            error.code === "INTERNAL_ERROR"
              ? logError("server-function.failed", {
                  functionId: serverFnMeta.id,
                  functionName: serverFnMeta.name,
                  requestId: error.requestId,
                  error: getFailureName(failure.cause),
                })
              : Effect.void,
          ),
        ),
      (error_) => error_ instanceof Response || isRedirect(error_) || isNotFound(error_),
    ),
  )

/** Runs the rest of the server function chain. It settles on its own and is not cancelled here. */
function continueChain<A>(next: () => Promise<A>) {
  return Effect.promise(next).pipe(Effect.uninterruptible)
}

const authenticatedSession = Effect.fn("authenticatedSession")(function* (
  context: AppRequestContext,
) {
  const session = yield* findRequestSession(context)
  if (!session) return yield* unauthenticatedFailure()
  const now = yield* DateTime.nowAsDate
  if (isBannedUser(session.user, now)) {
    return yield* forbiddenFailure("This account is banned.")
  }
  return session
})

export const authenticatedServerFunctionMiddleware = createMiddleware({ type: "function" }).server(
  ({ context, next }) =>
    runRequestEffect(
      Effect.gen(function* () {
        // The session lookup and the handler share this request's D1 session.
        const { client: database } = yield* Database
        const session = yield* authenticatedSession(context)
        return yield* continueChain(() => next({ context: { database, session } }))
      }).pipe(withDatabase(context.env.DB)),
    ),
)

const requireActiveAdministrator = Effect.fn("requireActiveAdministrator")(function* (
  userId: string,
) {
  const currentUser = yield* query("administrator.current-user", (database) =>
    database
      .select({
        role: schema.user.role,
        banned: schema.user.banned,
        banExpires: schema.user.banExpires,
      })
      .from(schema.user)
      .where(eq(schema.user.id, userId))
      .get(),
  )
  const now = yield* DateTime.nowAsDate
  if (!currentUser || !isActiveAdministrator(currentUser, now)) {
    return yield* forbiddenFailure("Administrator access is required.")
  }
  return currentUser
})

export const administratorServerFunctionMiddleware = createMiddleware({ type: "function" })
  .middleware([authenticatedServerFunctionMiddleware])
  .server(({ context, next }) =>
    runRequestEffect(
      requireActiveAdministrator(context.session.user.id).pipe(
        Effect.andThen(continueChain(() => next())),
        Effect.provideService(Database, { client: context.database }),
      ),
    ),
  )
