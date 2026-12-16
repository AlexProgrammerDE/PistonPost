import { Effect, Result, Schema } from "effect"
import { Base64Url } from "effect/encoding"

import { readPushOwner, writePushOwner } from "@/lib/pwa/local-store"
import { getActiveAppWorker } from "@/lib/pwa/registration"
import { pushSubscriptionInputSchema } from "@/push/subscription"

export function supportsPushNotifications() {
  return (
    typeof window !== "undefined" &&
    globalThis.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in globalThis &&
    "Notification" in globalThis
  )
}

export function decodeVapidPublicKey(value: string) {
  return Base64Url.decode(value).pipe(Result.map((bytes) => Uint8Array.from(bytes)))
}

/** A browser push request failed. */
export class PushDeviceError extends Schema.TaggedError<
  PushDeviceError,
  { readonly brand: unique symbol }
>()("PushDeviceError", { cause: Schema.Unknown }) {}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => PushDeviceError.make({ cause }) })
}

/** Returns this browser's push subscription when notifications are allowed, or null. */
export const getExistingPushSubscription = Effect.gen(function* () {
  if (!supportsPushNotifications() || Notification.permission !== "granted") return null
  const registration = yield* getActiveAppWorker
  return yield* attempt(() => registration.pushManager.getSubscription())
})

/** Tells whether a subscription was created with the server key the app uses now. */
export function pushSubscriptionUsesKey(
  subscription: { readonly options: { readonly applicationServerKey: ArrayBuffer | null } },
  expected: Uint8Array,
) {
  const current = subscription.options.applicationServerKey
  if (!current) return false
  const actual = new Uint8Array(current)
  return (
    actual.length === expected.length && actual.every((byte, index) => byte === expected[index])
  )
}

type PushOwnership = "owned" | "unclaimed" | "other-account"

/** Decides whether the signed-in account may use the push subscription in this browser. */
export function pushOwnership(owner: string | null, userId: string): PushOwnership {
  if (owner === null) return "unclaimed"
  return owner === userId ? "owned" : "other-account"
}

// Without local storage the owner is unknown. Treat it like a subscription from before owners were
// recorded instead of turning push off on every load.
const readPushOwnerOrUnknown = readPushOwner.pipe(Effect.orElseSucceed(() => null))

/** Records the account that turned on push in this browser. Local storage failures are ignored. */
export const recordPushOwner = Effect.fn("Push.recordOwner")(function* (userId: string | null) {
  yield* writePushOwner(userId).pipe(
    Effect.catch(() => Effect.logDebug("Could not save push subscription ownership")),
  )
})

/**
 * Returns this browser's push subscription when the signed-in account may use it. Push belongs to
 * the account that turned it on, so a subscription from another account is removed instead of
 * moving that browser's notifications to whoever signs in next.
 */
export const getOwnedPushSubscription = Effect.fn("Push.getOwnedSubscription")(function* (
  userId: string,
) {
  const subscription = yield* getExistingPushSubscription
  if (!subscription) return null
  const owner = yield* readPushOwnerOrUnknown
  const ownership = pushOwnership(owner, userId)
  if (ownership === "other-account") {
    yield* attempt(() => subscription.unsubscribe())
    yield* recordPushOwner(null)
    return null
  }
  if (ownership === "unclaimed") yield* recordPushOwner(userId)
  return subscription
})

export const createPushSubscription = Effect.fn("Push.createSubscription")(function* (
  applicationServerKey: Uint8Array<ArrayBuffer>,
) {
  const registration = yield* getActiveAppWorker
  return yield* attempt(() =>
    registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    }),
  )
})

export function serializePushSubscription(subscription: PushSubscription) {
  const value = subscription.toJSON()
  return Schema.decodeUnknownEffect(pushSubscriptionInputSchema)(
    {
      endpoint: value.endpoint,
      expirationTime: value.expirationTime ?? null,
      keys: value.keys,
    },
    { errors: "all" },
  )
}
