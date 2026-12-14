import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"
import { userFacingServerMessage } from "@/lib/server-function-error"

/** A failed admin change. `cause` holds the original error, so its server message survives. */
class AdminActionError extends Schema.TaggedError<
  AdminActionError,
  { readonly brand: unique symbol }
>()("AdminActionError", { cause: Schema.Unknown }) {}

const isAdminActionError = Schema.is(AdminActionError)

/** The message the server gave for a failed admin change, if any. */
export function adminActionMessage(error: unknown) {
  return userFacingServerMessage(isAdminActionError(error) ? error.cause : error)
}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => AdminActionError.make({ cause }) })
}

/**
 * Runs one admin change, reports it, then reloads the route data so the screen shows the change. It
 * is the mutation function of admin actions, so TanStack Query keeps the pending and error state.
 * Changes on different rows run side by side, and each one finishes after its row goes away.
 */
export const adminActionAtom = appRuntime
  .fn(
    Effect.fn("Admin.action")(function* ({
      run,
      onDone,
      router,
    }: {
      readonly run: () => Promise<unknown>
      /** Reports the saved change before the screen reloads. */
      readonly onDone: () => void
      readonly router: { readonly invalidate: () => Promise<void> }
    }) {
      yield* attempt(run)
      onDone()
      yield* attempt(() => router.invalidate())
    }),
    { concurrent: true },
  )
  .pipe(Atom.keepAlive)

const ADMIN_SEARCH_DELAY = "300 millis"

/**
 * Runs `apply` once the admin search box has been still for a moment. A new call, or setting
 * `Atom.Interrupt`, cancels the waiting one, so only the last search is sent.
 */
export const adminSearchDelayAtom = appRuntime.fn(
  Effect.fn("Admin.searchDelay")(function* (apply: () => void) {
    yield* Effect.sleep(ADMIN_SEARCH_DELAY)
    apply()
  }),
)
