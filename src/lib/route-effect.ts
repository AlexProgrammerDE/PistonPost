import { Effect } from "effect"

/**
 * The router boundary. Route `beforeLoad`, `loader` and `head` functions return this, so each call
 * runs one program. A failure rejects with the failure itself: `redirect()` and `notFound()` reach
 * the router unchanged, and so does an error from a server function.
 */
export function runRouteEffect<A, E>(program: Effect.Effect<A, E>) {
  // oxlint-disable-next-line eslint/no-restricted-properties -- TanStack Router loaders, beforeLoad and head are not Effect-aware and take a Promise.
  return Effect.runPromise(program)
}
