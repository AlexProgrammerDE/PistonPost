import { Effect } from "effect"

import { createPushSubscription, PushDeviceError } from "@/lib/push-notifications"
import { removePushSubscription } from "@/server/push-subscriptions"

/**
 * Replaces a subscription made with an older server key, which can no longer receive push. It
 * retires the old one on the server first, then subscribes again with the current key.
 */
export const replaceOutdatedSubscription = Effect.fn("Push.replaceOutdatedSubscription")(function* (
  subscription: PushSubscription,
  applicationServerKey: Uint8Array<ArrayBuffer>,
) {
  yield* Effect.tryPromise({
    try: () => removePushSubscription({ data: { endpoint: subscription.endpoint } }),
    catch: (cause) => PushDeviceError.make({ cause }),
  }).pipe(Effect.catch(() => Effect.logDebug("Could not remove the previous push endpoint")))
  yield* Effect.tryPromise({
    try: () => subscription.unsubscribe(),
    catch: (cause) => PushDeviceError.make({ cause }),
  })
  return yield* createPushSubscription(applicationServerKey)
})
