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

/**
 * Runs one auth UI action on the app runtime and drops its result. With `mode: "promise"`, a
 * failure rejects with the original error, so TanStack Form and the auth error messages see the
 * server's error unchanged. Actions run side by side and keep running after their component
 * unmounts, like the handlers they replace.
 */
export const authActionAtom = appRuntime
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
