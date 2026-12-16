import { useAtomSet } from "@effect/atom-react"
import { Console, Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"
import { useId } from "react"

import { appRuntime } from "@/lib/atom-runtime"

/** A rejected Better Auth client or TanStack Query call. `cause` is the original error. */
export class AuthCallError extends Schema.TaggedError<
  AuthCallError,
  { readonly brand: unique symbol }
>()("AuthCallError", { cause: Schema.Unknown }) {}

/** Calls a Promise-based auth API. A rejection or a synchronous throw becomes an `AuthCallError`. */
export function authCall<A>(call: () => Promise<A>) {
  return Effect.tryPromise({ try: call, catch: (cause) => AuthCallError.make({ cause }) })
}

/** Upstream components pass full provider errors to Console.error. Only forward known operations. */
export const redactAuthConsole = Effect.updateService(Console.Console, (sink) => ({
  ...sink,
  error: (label: unknown) => {
    const operation =
      label === "[Better Auth UI] Copy failed"
        ? "copy"
        : label === "[Better Auth UI] Image operation failed"
          ? "image"
          : "request"
    sink.error("auth.action.failed", { operation })
  },
}))

const makeAuthActionAtom = () =>
  appRuntime
    .fn(
      (action: Effect.Effect<unknown, AuthCallError>) =>
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The promise-mode rejection must be the original Better Auth error, which TanStack Form and TanStack Query read.
        action.pipe(
          redactAuthConsole,
          Effect.asVoid,
          Effect.mapError(({ cause }) => cause),
        ),
      { concurrent: true },
    )
    .pipe(Atom.keepAlive)

/**
 * Starts one auth UI action on the app runtime and drops its result. Actions run side by side and
 * keep running after their component unmounts, like the handlers they replace. Nothing waits for
 * this atom, so use `authPromiseActionAtom` when the caller needs the outcome.
 */
export const authActionAtom = makeAuthActionAtom()

/**
 * Runs auth UI actions for one caller that waits with `mode: "promise"`, keyed by a caller id. A
 * failure rejects with the original error, so TanStack Form and the auth error messages see the
 * server's error unchanged.
 *
 * A concurrent function atom settles only when every action it runs has settled, and a failure
 * rejects every promise that waits for it. Each caller needs its own atom, so one form's failure or
 * slow request never reaches another form. A form submit started on `authActionAtom` waits for its
 * `onSubmit` action, so that action must run here. On the same atom, each would wait for the other
 * and the form would stay submitting.
 */
export const authPromiseActionAtom = Atom.family((_callerId: string) => makeAuthActionAtom())

/** Runs auth actions on this component's own `authPromiseActionAtom` and resolves with each outcome. */
export function useAuthPromiseAction() {
  return useAtomSet(authPromiseActionAtom(useId()), { mode: "promise" })
}
