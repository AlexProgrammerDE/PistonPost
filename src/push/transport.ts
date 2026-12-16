import { Clock, Context, Effect, Layer, Schema, Number as EffectNumber } from "effect"
import * as webPush from "web-push"

import { isTrustedPushEndpoint } from "./subscription"

const pushPayloadSchema = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  url: Schema.String,
  tag: Schema.String,
})

export type PushNotificationPayload = typeof pushPayloadSchema.Type

export type PushTarget = Readonly<{
  endpoint: string
  expirationTime: number | null
  keys: Readonly<{
    p256dh: string
    auth: string
  }>
}>

export class PushSubscriptionExpired extends Schema.TaggedError<
  PushSubscriptionExpired,
  { readonly brand: unique symbol }
>()("PushSubscriptionExpired", { statusCode: Schema.Finite }) {}

export class PushRateLimited extends Schema.TaggedError<
  PushRateLimited,
  { readonly brand: unique symbol }
>()("PushRateLimited", {
  retryAfterSeconds: Schema.Finite,
}) {}

export class PushDeliveryError extends Schema.TaggedError<
  PushDeliveryError,
  { readonly brand: unique symbol }
>()("PushDeliveryError", { code: Schema.String, retryable: Schema.Boolean }) {}

export type PushTransportError = PushSubscriptionExpired | PushRateLimited | PushDeliveryError

export type PushTransportService = {
  readonly send: (
    target: PushTarget,
    payload: PushNotificationPayload,
  ) => Effect.Effect<void, PushTransportError>
}

export class PushTransport extends Context.Service<PushTransport, PushTransportService>()(
  "pistonpost/push/transport/PushTransport",
) {}

function retryAfterSeconds(headers: webPush.Headers, now: number) {
  const raw = headers["retry-after"]
  if (!raw) return 60
  const seconds = Number(raw)
  if (Number.isInteger(seconds) && seconds > 0) return Math.min(seconds, 15 * 60)
  const date = Date.parse(raw)
  if (Number.isNaN(date)) return 60
  return EffectNumber.clamp(Math.ceil((date - now) / 1000), { minimum: 1, maximum: 15 * 60 })
}

/** Sorts a send failure. `now` is the epoch time in milliseconds, for a Retry-After date. */
export function classifyPushFailure(cause: unknown, now: number): PushTransportError {
  if (cause instanceof webPush.WebPushError) {
    if (cause.statusCode === 404 || cause.statusCode === 410) {
      return PushSubscriptionExpired.make({ statusCode: cause.statusCode })
    }
    if (cause.statusCode === 429) {
      return PushRateLimited.make({ retryAfterSeconds: retryAfterSeconds(cause.headers, now) })
    }
    return PushDeliveryError.make({
      code: `provider-${cause.statusCode}`,
      retryable: cause.statusCode >= 500,
    })
  }
  return transportFailure()
}

/** The provider rejected a send. It is classified before it leaves the transport. */
class PushSendFailure extends Schema.TaggedError<
  PushSendFailure,
  { readonly brand: unique symbol }
>()("PushSendFailure", { cause: Schema.Unknown }) {}

const transportFailure = () => PushDeliveryError.make({ code: "transport", retryable: true })

/** A failed private key read counts as a retryable transport failure. */
export function createWebPushTransport<E>(config: {
  readonly subject: string
  readonly publicKey: string
  readonly privateKey: Effect.Effect<string, E>
}): PushTransportService {
  return {
    send: (target, payload) => {
      if (!isTrustedPushEndpoint(target.endpoint)) {
        return Effect.fail(PushDeliveryError.make({ code: "endpoint-rejected", retryable: false }))
      }
      return Effect.gen(function* () {
        const json = yield* Schema.encodeEffect(Schema.fromJsonString(pushPayloadSchema))(
          payload,
        ).pipe(Effect.mapError(transportFailure))
        const privateKey = yield* config.privateKey.pipe(Effect.mapError(transportFailure))
        yield* Effect.tryPromise({
          try: () =>
            webPush.sendNotification(target, json, {
              TTL: 24 * 60 * 60,
              urgency: "normal",
              topic: payload.tag.slice(0, 32),
              timeout: 10_000,
              vapidDetails: {
                subject: config.subject,
                publicKey: config.publicKey,
                privateKey,
              },
            }),
          catch: (cause) => PushSendFailure.make({ cause }),
        }).pipe(
          // Classify when the failure arrives, so a Retry-After date counts from then.
          Effect.catchTag("PushSendFailure", ({ cause }) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) => Effect.fail(classifyPushFailure(cause, now))),
            ),
          ),
        )
      })
    },
  }
}

export function webPushTransportLayer<E>(config: {
  readonly subject: string
  readonly publicKey: string
  readonly privateKey: Effect.Effect<string, E>
}) {
  return Layer.succeed(PushTransport, createWebPushTransport(config))
}
