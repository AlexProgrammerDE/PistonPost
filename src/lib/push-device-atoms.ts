import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { toast } from "sonner"

import {
  createPushSubscription,
  getExistingPushSubscription,
  getOwnedPushSubscription,
  decodeVapidPublicKey,
  pushSubscriptionUsesKey,
  recordPushOwner,
  serializePushSubscription,
  supportsPushNotifications,
} from "@/lib/push-notifications"
import { replaceOutdatedSubscription } from "@/lib/push-subscription-replacement"
import { removePushSubscription, upsertPushSubscription } from "@/server/push-subscriptions"

export type PushDeviceState =
  | "checking"
  | "disabled"
  | "enabled"
  | "denied"
  | "unsupported"
  | "not-configured"

export type PushDeviceKey = {
  readonly userId: string | null
  readonly vapidPublicKey: string | null
}

class PushDeviceUpdateError extends Schema.TaggedError<
  PushDeviceUpdateError,
  { readonly brand: unique symbol }
>()("PushDeviceUpdateError", { cause: Schema.Unknown }) {}

function updateFailed(cause: unknown) {
  return PushDeviceUpdateError.make({ cause })
}

const inspectPushDevice = Effect.fn("PushDevice.inspect")(function* ({
  userId,
  vapidPublicKey,
}: PushDeviceKey) {
  if (!vapidPublicKey) return "not-configured"
  if (!supportsPushNotifications()) return "unsupported"
  if (Notification.permission === "denied") return "denied"
  if (!userId) return "checking"
  const subscription = yield* getOwnedPushSubscription(userId)
  return subscription ? "enabled" : "disabled"
})

/** Emits when the page becomes visible. */
const pageShown = Stream.suspend(() =>
  Stream.fromEventListener(document, "visibilitychange").pipe(
    Stream.filter(() => document.visibilityState === "visible"),
  ),
)

/** Emits when the notification permission changes. */
const permissionChanged = Stream.unwrap(
  Effect.suspend(() =>
    supportsPushNotifications() && "permissions" in navigator
      ? Effect.tryPromise({
          try: () => navigator.permissions.query({ name: "notifications" }),
          catch: updateFailed,
        }).pipe(Effect.map((status) => Stream.fromEventListener(status, "change")))
      : Effect.succeed(Stream.empty),
  ),
).pipe(
  // A browser may expose the Permissions API without supporting notification queries.
  Stream.catchTag("PushDeviceUpdateError", () => Stream.empty),
)

/**
 * Changes when the page becomes visible or the notification permission changes. People fix a
 * blocked permission in browser or device settings, then come back.
 */
const pushDeviceRefreshSignal = Atom.make(
  // Each event is a new value, so every one refreshes the readers.
  Stream.merge(pageShown, permissionChanged),
)

/**
 * Inspects this browser for one user, again on each refresh signal. A newer inspection interrupts an
 * older one. A failed inspection reads as push being off.
 */
const pushDeviceInspectionAtom = Atom.family((key: PushDeviceKey) =>
  Atom.make((get) => {
    get(pushDeviceRefreshSignal)
    return inspectPushDevice(key).pipe(Effect.orElseSucceed((): PushDeviceState => "disabled"))
  }),
)

function isUpdating(registry: AtomRegistry.AtomRegistry, key: PushDeviceKey) {
  return (
    AsyncResult.isWaiting(registry.get(enablePushAtom(key))) ||
    AsyncResult.isWaiting(registry.get(disablePushAtom(key)))
  )
}

/**
 * The push state of this browser for one user. Each refresh signal inspects the device again. A
 * pending enable or disable owns the state, so inspections that finish meanwhile are dropped.
 * Server rendering shows the checking state, because push support lives in the browser.
 */
export const pushDeviceStateAtom = Atom.family((key: PushDeviceKey) =>
  Atom.writable(
    (get): PushDeviceState => {
      const inspection = get(pushDeviceInspectionAtom(key))
      if (
        AsyncResult.isSuccess(inspection) &&
        !inspection.waiting &&
        !isUpdating(get.registry, key)
      ) {
        return inspection.value
      }
      return Option.getOrElse(get.self<PushDeviceState>(), (): PushDeviceState => "checking")
    },
    (ctx, next: PushDeviceState) => {
      ctx.setSelf(next)
    },
  ).pipe(Atom.withServerValue((): PushDeviceState => "checking")),
)

export const enablePushAtom = Atom.family((key: PushDeviceKey) =>
  Atom.fn((_, get) =>
    Effect.gen(function* () {
      const { userId, vapidPublicKey } = key
      if (!vapidPublicKey || !userId) return
      const setState = (next: PushDeviceState) => {
        get.set(pushDeviceStateAtom(key), next)
      }
      const permission = yield* Effect.tryPromise({
        try: () => Notification.requestPermission(),
        catch: updateFailed,
      })
      if (permission === "denied") {
        setState("denied")
        return
      }
      if (permission !== "granted") {
        setState("disabled")
        toast.info("Push stays off. Turn it on again when you want notifications on this device.")
        return
      }
      yield* Effect.gen(function* () {
        // Reject malformed configuration before retiring an existing subscription.
        const applicationServerKey = yield* Effect.fromResult(decodeVapidPublicKey(vapidPublicKey))
        const existing = yield* getOwnedPushSubscription(userId)
        const subscription = !existing
          ? yield* createPushSubscription(applicationServerKey)
          : pushSubscriptionUsesKey(existing, applicationServerKey)
            ? existing
            : yield* replaceOutdatedSubscription(existing, applicationServerKey)
        const data = yield* serializePushSubscription(subscription)
        yield* Effect.tryPromise({
          try: () => upsertPushSubscription({ data }),
          catch: updateFailed,
        })
        yield* recordPushOwner(userId)
      }).pipe(Effect.mapError(updateFailed))
      setState("enabled")
      toast.success("Push notifications are on for this device")
    }).pipe(
      Effect.catchTag("PushDeviceUpdateError", () =>
        Effect.sync(() => {
          toast.error("Push notifications could not be turned on. Try again.")
        }),
      ),
    ),
  ),
)

export const disablePushAtom = Atom.family((key: PushDeviceKey) =>
  Atom.fn((_, get) =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const subscription = yield* getExistingPushSubscription
        if (subscription) {
          yield* Effect.tryPromise({
            try: () => removePushSubscription({ data: { endpoint: subscription.endpoint } }),
            catch: updateFailed,
          })
          yield* Effect.tryPromise({ try: () => subscription.unsubscribe(), catch: updateFailed })
        }
        yield* recordPushOwner(null)
      }).pipe(Effect.mapError(updateFailed))
      get.set(pushDeviceStateAtom(key), "disabled")
      toast.success("Push notifications are off for this device")
    }).pipe(
      Effect.catchTag("PushDeviceUpdateError", () =>
        Effect.sync(() => {
          toast.error("Push notifications could not be turned off. Try again.")
        }),
      ),
    ),
  ),
)
