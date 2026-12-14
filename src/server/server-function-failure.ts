import { type Context, Effect, Schema, SchemaIssue } from "effect"

import {
  AuthorizationError,
  ConflictError,
  InvalidCursorError,
  NotFoundError,
} from "@/domain/errors"
import { UnsubscribeTokenError } from "@/email/unsubscribe"
import {
  parseServerFunctionError,
  serverFunctionErrorSchema,
  ServerFunctionClientError,
  type ServerFunctionError,
} from "@/lib/server-function-error"
import { randomUuid } from "@/lib/server-uuid"
import { HUMAN_VERIFICATION_ERROR_MESSAGE } from "@/lib/turnstile"
import { StreamDirectUploadError } from "@/server/stream-direct-upload"
import { TurnstileVerificationError } from "@/server/turnstile"

export class ServerFunctionFailure extends Schema.TaggedError<
  ServerFunctionFailure,
  { readonly brand: unique symbol }
>()("ServerFunctionFailure", { error: serverFunctionErrorSchema, cause: Schema.Unknown }) {}

function failure(error: ServerFunctionError, cause: unknown = error) {
  return ServerFunctionFailure.make({ error, cause })
}

export function invalidInputFailure(message: string, issues: ServerFunctionErrorIssues = []) {
  return failure({ code: "INVALID_INPUT", message, issues })
}

export function unauthenticatedFailure(message = "Sign in to continue.") {
  return failure({ code: "UNAUTHENTICATED", message })
}

export function forbiddenFailure(message = "You do not have permission to do that.") {
  return failure({ code: "FORBIDDEN", message })
}

export function notFoundFailure(message: string) {
  return failure({ code: "NOT_FOUND", message })
}

export function conflictFailure(message: string) {
  return failure({ code: "CONFLICT", message })
}

export function rateLimitedFailure(message: string, retryAfterSeconds = 60) {
  return failure({ code: "RATE_LIMITED", message, retryAfterSeconds })
}

export function internalFailure(cause: unknown, message = "Something went wrong. Try again.") {
  return randomUuid.pipe(
    Effect.map((requestId) => failure({ code: "INTERNAL_ERROR", message, requestId }, cause)),
  )
}

type ServerFunctionErrorIssues = {
  readonly path: string
  readonly message: string
}[]

function schemaIssues(error: Schema.SchemaError): ServerFunctionErrorIssues {
  return SchemaIssue.makeFormatterStandardSchemaV1()(error.issue)
    .issues.slice(0, 20)
    .map((issue) => ({
      path: (issue.path ?? []).map(String).join("."),
      message: issue.message.slice(0, 500),
    }))
}

export function normalizeServerFunctionFailure(cause: unknown) {
  if (Schema.is(ServerFunctionFailure)(cause)) return Effect.succeed(cause)
  if (cause instanceof ServerFunctionClientError) {
    return Effect.succeed(failure(cause.details, cause))
  }
  const wireError = parseServerFunctionError(cause)
  if (wireError) return Effect.succeed(failure(wireError, cause))
  if (cause instanceof Schema.SchemaError) {
    return Effect.succeed(invalidInputFailure("Check the submitted values.", schemaIssues(cause)))
  }
  return internalFailure(cause)
}

/** Project only declared public fields before TanStack serializes a thrown failure. */
export const publicServerFunctionError = Effect.fn("ServerFunction.publicError")(function* (
  cause: unknown,
) {
  const normalized = yield* normalizeServerFunctionFailure(cause)
  return yield* Schema.decodeEffect(serverFunctionErrorSchema)(normalized.error, {
    errors: "all",
  }).pipe(Effect.orDie)
})

export function mapEffectFailure(cause: unknown) {
  if (Schema.is(ServerFunctionFailure)(cause)) return Effect.succeed(cause)
  if (Schema.is(AuthorizationError)(cause)) {
    return Effect.succeed(
      cause.reason === "Authentication is required for this action."
        ? unauthenticatedFailure()
        : forbiddenFailure(cause.reason),
    )
  }
  if (Schema.is(NotFoundError)(cause)) {
    return Effect.succeed(notFoundFailure(`The ${cause.entity} was not found.`))
  }
  if (Schema.is(InvalidCursorError)(cause)) {
    return Effect.succeed(invalidInputFailure("The pagination cursor is invalid."))
  }
  if (Schema.is(ConflictError)(cause)) {
    return Effect.succeed(
      conflictFailure(
        `This ${cause.entity} was changed in another tab or device. Reload the page and try again.`,
      ),
    )
  }
  if (Schema.is(TurnstileVerificationError)(cause)) {
    return cause.reason === "rejected"
      ? Effect.succeed(invalidInputFailure(HUMAN_VERIFICATION_ERROR_MESSAGE))
      : internalFailure(cause)
  }
  if (Schema.is(StreamDirectUploadError)(cause)) {
    return internalFailure(cause, "The video upload could not be started. Try again.")
  }
  if (Schema.is(UnsubscribeTokenError)(cause)) {
    return cause.message.startsWith("The link")
      ? Effect.succeed(invalidInputFailure(cause.message))
      : internalFailure(cause)
  }
  return internalFailure(cause)
}

/**
 * Server code leaves Effect only here: at TanStack server function and server route boundaries,
 * and for Worker background work. A failure rejects the promise with the failure itself.
 */
function runServerBoundary<Success, Failure>(
  effect: Effect.Effect<Success, Failure>,
  options?: { readonly signal?: AbortSignal },
) {
  // oxlint-disable-next-line eslint/no-restricted-properties -- TanStack server functions and server routes take a Promise; this is their single boundary.
  return Effect.runPromise(effect, options)
}

/** Rejects with the mapped server function failure, which TanStack Start serializes. */
export function runServerEffect<Success, Failure>(
  effect: Effect.Effect<Success, Failure>,
  options?: { readonly signal?: AbortSignal },
) {
  return runServerBoundary(
    effect.pipe(Effect.catch((error) => Effect.flatMap(mapEffectFailure(error), Effect.fail))),
    options,
  )
}

/**
 * Settles the rest of a server function chain. It is not cancelled here. Framework control flow
 * such as a redirect passes through. Every other failure becomes its public wire error, which is
 * reported and then thrown for TanStack Start to serialize.
 */
export function runPublicServerFunctionChain<A>(
  next: () => Promise<A>,
  report: (error: ServerFunctionError, failure: ServerFunctionFailure) => Effect.Effect<void>,
  passesThrough: (cause: unknown) => boolean,
) {
  return runServerBoundary(
    // A rejection of the chain is a defect here, which the boundary rethrows unchanged.
    Effect.promise(next).pipe(
      Effect.catchDefect((error) =>
        passesThrough(error)
          ? Effect.die(error)
          : Effect.gen(function* () {
              const normalized = yield* normalizeServerFunctionFailure(error)
              const publicError = yield* publicServerFunctionError(normalized)
              yield* report(publicError, normalized)
              return yield* Effect.fail(publicError)
            }),
      ),
    ),
  )
}

/** Hands work to the Worker after the response. It keeps the services of the calling program. */
export const waitUntilEffect = <A, E, R>(
  executionContext: Pick<ExecutionContext, "waitUntil">,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.contextWith((services: Context.Context<R>) =>
    Effect.sync(() => {
      executionContext.waitUntil(runServerBoundary(effect.pipe(Effect.provideContext(services))))
    }),
  )
