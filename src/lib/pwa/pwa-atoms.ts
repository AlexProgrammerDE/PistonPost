import { Effect } from "effect"

import { appRuntime } from "@/lib/atom-runtime"

import { reconcileDraftAccount } from "./local-draft"
import { reconcileLocalAccount } from "./local-store"
import { registerAppWorker } from "./registration"

const clearAppBadge = Effect.suspend(() =>
  "clearAppBadge" in navigator
    ? Effect.tryPromise({ try: () => navigator.clearAppBadge(), catch: () => undefined }).pipe(
        Effect.catch(() => Effect.logDebug("Application badge could not be cleared")),
      )
    : Effect.void,
)

/** Clears the app badge while the page is visible, because the person has seen the news. */
const clearBadgeIfSeen = Effect.suspend(() =>
  document.visibilityState === "visible" ? clearAppBadge : Effect.void,
)

/** Clears the app badge when the page is visible. */
export const clearSeenBadgeAtom = appRuntime.fn(() => clearBadgeIfSeen)

/** Registers the service worker, then clears the badge if the page is visible. */
export const registerAppWorkerAtom = appRuntime.fn(() =>
  registerAppWorker.pipe(
    Effect.andThen(clearBadgeIfSeen),
    Effect.catch(() => Effect.logDebug("Service worker registration failed")),
  ),
)

/**
 * Keeps the data on this device for the signed-in account only: the composer draft, pending shares
 * and the app badge. Each part works on its own, so one that fails leaves the others alone.
 */
export const reconcileLocalAccountAtom = appRuntime.fn(
  Effect.fn("Pwa.reconcileLocalAccount")(function* (userId: string | null) {
    // Composing still works without local storage.
    yield* reconcileDraftAccount(userId).pipe(
      Effect.catch(() => Effect.logDebug("Local draft account could not be reconciled")),
    )
    yield* Effect.all(
      [
        reconcileLocalAccount(userId).pipe(
          Effect.catch(() => Effect.logDebug("Local push account could not be reconciled")),
        ),
        userId ? Effect.void : clearAppBadge,
      ],
      { concurrency: "unbounded", discard: true },
    )
  }),
)
