import { afterAll, afterEach, beforeEach, describe, expect, spyOn } from "bun:test"

import { Deferred, Effect } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { toast } from "sonner"

import { disablePushAtom, enablePushAtom, pushDeviceStateAtom } from "@/lib/push-device-atoms"
import * as pushNotifications from "@/lib/push-notifications"
import { effectTest } from "@/tests/effect-test"
import { runTestPromise } from "@/tests/run-test-effect"
import { settle } from "@/tests/test-time"

const supportsPushNotifications = spyOn(pushNotifications, "supportsPushNotifications")
const getOwnedPushSubscription = spyOn(pushNotifications, "getOwnedPushSubscription")
const toastInfo = spyOn(toast, "info")

const key = { userId: "user-1", vapidPublicKey: "server-key" }
const subscription: PushSubscription = {
  endpoint: "https://push.example/subscription-1",
  expirationTime: null,
  options: { applicationServerKey: null, userVisibleOnly: true },
  getKey: () => null,
  toJSON: () => ({ endpoint: "https://push.example/subscription-1" }),
  unsubscribe: () => Promise.resolve(true),
}
const originalDocument = globalThis.document
const originalNotification = globalThis.Notification

/** Resolves on a later microtask, as reading the browser subscription does. */
function owned(value: PushSubscription | null) {
  return Effect.promise(() => Promise.resolve(value))
}

let requestPermission: () => Promise<NotificationPermission>

function showPage() {
  globalThis.document.dispatchEvent(new Event("visibilitychange"))
}

function mountDevice() {
  const registry = AtomRegistry.make()
  registry.mount(pushDeviceStateAtom(key))
  registry.mount(enablePushAtom(key))
  registry.mount(disablePushAtom(key))
  return registry
}

describe("push device atoms", () => {
  beforeEach(() => {
    supportsPushNotifications.mockReturnValue(true)
    getOwnedPushSubscription.mockReturnValue(owned(null))
    toastInfo.mockReturnValue("")
    requestPermission = () => Promise.resolve("default")
    // Bun has no DOM. The atoms only listen on the document, read its visibility and use the
    // notification permission.
    Object.assign(globalThis, {
      document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
      Notification: { permission: "default", requestPermission: () => requestPermission() },
    })
  })

  afterEach(() => {
    globalThis.document = originalDocument
    globalThis.Notification = originalNotification
  })

  afterAll(() => {
    supportsPushNotifications.mockRestore()
    getOwnedPushSubscription.mockRestore()
    toastInfo.mockRestore()
  })

  effectTest("inspects the device again when the page becomes visible", () =>
    Effect.gen(function* () {
      const registry = mountDevice()
      expect(registry.get(pushDeviceStateAtom(key))).toBe("checking")
      yield* settle
      expect(registry.get(pushDeviceStateAtom(key))).toBe("disabled")

      getOwnedPushSubscription.mockReturnValue(owned(subscription))
      showPage()
      yield* settle

      expect(registry.get(pushDeviceStateAtom(key))).toBe("enabled")
    }),
  )

  effectTest("drops inspections that finish while enabling is pending", () =>
    Effect.gen(function* () {
      const registry = mountDevice()
      yield* settle
      const permission = yield* Deferred.make<NotificationPermission>()
      requestPermission = () => permission.pipe(Deferred.await, runTestPromise)

      registry.set(enablePushAtom(key), undefined)
      getOwnedPushSubscription.mockReturnValue(owned(subscription))
      showPage()
      yield* settle

      expect(registry.get(pushDeviceStateAtom(key))).toBe("disabled")

      yield* Deferred.succeed(permission, "denied")
      yield* settle

      expect(registry.get(pushDeviceStateAtom(key))).toBe("denied")
      expect(toastInfo).not.toHaveBeenCalled()
    }),
  )
})
