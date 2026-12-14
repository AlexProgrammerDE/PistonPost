import { Effect } from "effect"
import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"
import { readLocalDraft, removeLocalDraft, saveLocalDraft } from "@/lib/pwa/local-draft"

/**
 * The draft this device held when the composer opened. It is read once while the composer is
 * mounted, so autosaves never become recovery prompts. Server rendering keeps the loading state,
 * because the draft lives in this browser.
 */
export const initialDraftAtom = Atom.family((userId: string | null) =>
  appRuntime
    .atom(userId ? readLocalDraft(userId) : Effect.succeed(null))
    .pipe(Atom.withServerValueInitial),
)

/**
 * Saves the composer values, after half a second when `wait` is set. A new call replaces a waiting
 * save, so typing saves once it pauses, and a call without `wait` saves at once. `read` gives the
 * values to save, or undefined to skip the save.
 */
export const saveDraftAtom = appRuntime.fn(
  Effect.fn("ComposerDraft.save")(function* ({
    userId,
    read,
    wait,
    onUnavailable,
  }: {
    readonly userId: string
    readonly read: () => unknown
    readonly wait: boolean
    readonly onUnavailable: () => void
  }) {
    if (wait) yield* Effect.sleep("500 millis")
    const values = read()
    if (values === undefined) return
    yield* saveLocalDraft(userId, values).pipe(Effect.catch(() => Effect.sync(onUnavailable)))
  }),
)

/** Removes the saved draft once its post is created. */
export const removeDraftAtom = appRuntime.fn(
  Effect.fn("ComposerDraft.remove")(function* ({
    userId,
    onUnavailable,
  }: {
    readonly userId: string
    readonly onUnavailable: () => void
  }) {
    yield* removeLocalDraft(userId).pipe(Effect.catch(() => Effect.sync(onUnavailable)))
  }),
)
