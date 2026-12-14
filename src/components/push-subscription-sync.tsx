"use client"

import { useSession } from "@better-auth-ui/react"
import { useAtomMount } from "@effect/atom-react"
import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"

import { authClient } from "@/auth/client"
import { appRuntime } from "@/lib/atom-runtime"
import {
  getOwnedPushSubscription,
  pushSubscriptionUsesKey,
  serializePushSubscription,
  supportsPushNotifications,
} from "@/lib/push-notifications"
import { replaceOutdatedSubscription } from "@/lib/push-subscription-replacement"
import { upsertPushSubscription } from "@/server/push-subscriptions"

class PushSubscriptionSyncError extends Schema.TaggedError<
  PushSubscriptionSyncError,
  { readonly brand: unique symbol }
>()("PushSubscriptionSyncError", { cause: Schema.Unknown }) {}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => PushSubscriptionSyncError.make({ cause }),
  })
}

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
        const owned = yield* attempt(() => getOwnedPushSubscription(userId))
        if (!owned) return
        const subscription = pushSubscriptionUsesKey(owned, vapidPublicKey)
          ? owned
          : yield* attempt(() => replaceOutdatedSubscription(owned, vapidPublicKey))
        const data = yield* attempt(() => serializePushSubscription(subscription))
        yield* attempt(() => upsertPushSubscription({ data }))
      }).pipe(Effect.ignore),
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
