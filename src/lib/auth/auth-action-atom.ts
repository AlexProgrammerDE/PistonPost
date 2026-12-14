import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"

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

const makeAuthActionAtom = () =>
  appRuntime
    .fn(
      (action: Effect.Effect<unknown, AuthCallError>) =>
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The promise-mode rejection must be the original Better Auth error, which TanStack Form and TanStack Query read.
        action.pipe(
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
 * Runs one auth UI action for a caller that waits with `mode: "promise"`. A failure rejects with the
 * original error, so TanStack Form and the auth error messages see the server's error unchanged.
 *
 * A concurrent function atom settles only when every action it runs has settled. A form submit
 * started on `authActionAtom` waits for its `onSubmit` action, so that action must run here. On the
 * same atom, each would wait for the other and the form would stay submitting.
 */
export const authPromiseActionAtom = makeAuthActionAtom()
