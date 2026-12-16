"use client"

import { useSession } from "@better-auth-ui/react"
import { useAtomMount } from "@effect/atom-react"
import { Effect } from "effect"
import { Atom } from "effect/reactivity"

import { authClient } from "@/auth/client"
import { appRuntime } from "@/lib/atom-runtime"
import {
  getOwnedPushSubscription,
  PushDeviceError,
  decodeVapidPublicKey,
  pushSubscriptionUsesKey,
  serializePushSubscription,
  supportsPushNotifications,
} from "@/lib/push-notifications"
import { replaceOutdatedSubscription } from "@/lib/push-subscription-replacement"
import { upsertPushSubscription } from "@/server/push-subscriptions"

type PushSubscriptionSyncKey = {
  readonly sessionId: string | null
  readonly userId: string | null
  readonly vapidPublicKey: string | null
}

/**
 * While mounted, sends this browser's push subscription to the server for the signed-in session, and
 * replaces a subscription made with an old key. A session or key change, or leaving the page,
 * interrupts it. Failures are ignored, because the next session tries again.
 */
const pushSubscriptionSyncAtom = Atom.family(
  ({ sessionId, userId, vapidPublicKey }: PushSubscriptionSyncKey) =>
    appRuntime.atom(
      Effect.gen(function* () {
        if (!sessionId || !userId || !vapidPublicKey || !supportsPushNotifications()) return
        if (Notification.permission !== "granted") return
        // Reject malformed configuration before retiring an existing subscription.
        const applicationServerKey = yield* Effect.fromResult(decodeVapidPublicKey(vapidPublicKey))
        const owned = yield* getOwnedPushSubscription(userId)
        if (!owned) return
        const subscription = pushSubscriptionUsesKey(owned, applicationServerKey)
          ? owned
          : yield* replaceOutdatedSubscription(owned, applicationServerKey)
        const data = yield* serializePushSubscription(subscription)
        yield* Effect.tryPromise({
          try: () => upsertPushSubscription({ data }),
          catch: (cause) => PushDeviceError.make({ cause }),
        })
      }).pipe(Effect.catch(() => Effect.logDebug("Push subscription sync failed"))),
    ),
)

export function PushSubscriptionSync({ vapidPublicKey }: { vapidPublicKey: string | null }) {
  const { data: session, isPending } = useSession(authClient)
  useAtomMount(
    pushSubscriptionSyncAtom({
      sessionId: isPending ? null : (session?.session.id ?? null),
      userId: isPending ? null : (session?.user.id ?? null),
      vapidPublicKey,
    }),
  )
  return null
}
