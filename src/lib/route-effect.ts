import { Effect } from "effect"

/**
 * The router boundary. Route `beforeLoad`, `loader` and `head` functions return this, so each call
 * runs one program. A failure rejects with the failure itself: `redirect()` and `notFound()` reach
 * the router unchanged, and so does an error from a server function.
 */
export function runRouteEffect<A, E>(program: Effect.Effect<A, E>) {
  return Effect.runPromise(program)
}
