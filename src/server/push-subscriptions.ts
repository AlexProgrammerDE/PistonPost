import { createServerFn } from "@tanstack/react-start"
import { and, eq } from "drizzle-orm"
import { DateTime, Option, Clock, Schema, Effect } from "effect"

import { query } from "@/db/database-service"
import { listActivePushSubscriptionIds } from "@/db/push-subscription-queries"
import * as schema from "@/db/schema"
import { serverFunctionValidator } from "@/lib/server-function-error"
import { randomUuid } from "@/lib/server-uuid"
import {
  hashPushEndpoint,
  pushSubscriptionInputSchema,
  type PushSubscriptionInput,
} from "@/push/subscription"
import { bindingOperation } from "@/server/operation"
import { effectHandler } from "@/server/request-effect"
import {
  conflictFailure,
  invalidInputFailure,
  rateLimitedFailure,
} from "@/server/server-function-failure"
import { authenticatedServerFunctionMiddleware } from "@/server/server-function-middleware"

const maxSubscriptionsPerUser = 10

function limitPushChanges(limiter: RateLimit, userId: string) {
  return bindingOperation("limitPushChanges.operation", () =>
    limiter.limit({ key: `push-subscription:${userId}` }),
  ).pipe(
    Effect.flatMap((limited) =>
      limited.success
        ? Effect.void
        : Effect.fail(
            rateLimitedFailure(
              "You're changing notifications too fast. Wait a minute and try again.",
            ),
          ),
    ),
  )
}

const activeSubscriptionCount = Effect.fn("activeSubscriptionCount")(function* (userId: string) {
  return (yield* listActivePushSubscriptionIds(userId)).length
})

const saveSubscription = Effect.fn("saveSubscription")(function* (
  userId: string,
  sessionId: string,
  input: PushSubscriptionInput,
) {
  if (input.expirationTime !== null && input.expirationTime <= (yield* Clock.currentTimeMillis)) {
    return yield* invalidInputFailure("This push subscription has already expired.")
  }
  let expirationTime: Date | null = null
  if (input.expirationTime !== null) {
    const parsed = DateTime.make(input.expirationTime)
    if (Option.isNone(parsed))
      return yield* invalidInputFailure("This push subscription has an invalid expiration time.")
    expirationTime = DateTime.toDateUtc(parsed.value)
  }
  const endpointHash = yield* hashPushEndpoint(input.endpoint)
  const existing = yield* query("saveSubscription.existing", (database) =>
    database
      .select({ id: schema.pushSubscriptions.id, userId: schema.pushSubscriptions.userId })
      .from(schema.pushSubscriptions)
      .where(eq(schema.pushSubscriptions.endpointHash, endpointHash))
      .get(),
  )
  if (
    (!existing || existing.userId !== userId) &&
    (yield* activeSubscriptionCount(userId)) >= maxSubscriptionsPerUser
  ) {
    return yield* conflictFailure("Remove another push-enabled device before adding this one.")
  }

  const now = yield* DateTime.nowAsDate
  const id = existing?.id ?? (yield* randomUuid)
  yield* query("saveSubscription.operation", (database) =>
    database
      .insert(schema.pushSubscriptions)
      .values({
        id,
        userId,
        sessionId,
        endpoint: input.endpoint,
        endpointHash,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        expirationTime,
      })
      .onConflictDoUpdate({
        target: schema.pushSubscriptions.endpointHash,
        set: {
          userId,
          sessionId,
          endpoint: input.endpoint,
          p256dh: input.keys.p256dh,
          auth: input.keys.auth,
          expirationTime,
          lastSuccessAt: null,
          disabledAt: null,
          createdAt: now,
          updatedAt: now,
        },
      }),
  )
  return { enabled: true as const }
})

export const upsertPushSubscription = createServerFn({ method: "POST" })
  .middleware([authenticatedServerFunctionMiddleware])
  .validator(serverFunctionValidator(pushSubscriptionInputSchema))
  .handler(
    effectHandler(({ context, data }) =>
      Effect.gen(function* () {
        const { session } = context
        yield* limitPushChanges(context.env.USER_RATE_LIMITER, session.user.id)
        return yield* saveSubscription(session.user.id, session.session.id, data).pipe(
          Effect.uninterruptible,
        )
      }),
    ),
  )

export const removePushSubscription = createServerFn({ method: "POST" })
  .middleware([authenticatedServerFunctionMiddleware])
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        endpoint: Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(2048)),
      }),
    ),
  )
  .handler(
    effectHandler(({ context, data }) =>
      Effect.gen(function* () {
        const { session } = context
        yield* limitPushChanges(context.env.USER_RATE_LIMITER, session.user.id)
        const endpointHash = yield* hashPushEndpoint(data.endpoint)
        return yield* Effect.gen(function* () {
          yield* query("removePushSubscription.operation", (database) =>
            database
              .delete(schema.pushSubscriptions)
              .where(
                and(
                  eq(schema.pushSubscriptions.userId, session.user.id),
                  eq(schema.pushSubscriptions.endpointHash, endpointHash),
                ),
              ),
          )
          return { enabled: false as const }
        }).pipe(Effect.uninterruptible)
      }),
    ),
  )
