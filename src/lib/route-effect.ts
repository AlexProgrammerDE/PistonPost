import { Cause, Effect } from "effect"

import { runEffectBoundary } from "@/lib/effect-boundary"

/**
 * The router boundary. Route `beforeLoad`, `loader` and `head` functions return this, so each call
 * runs one program. A failure rejects with the failure itself: `redirect()` and `notFound()` reach
 * the router unchanged, and so does an error from a server function.
 */
export function runRouteEffect<A, E>(program: Effect.Effect<A, E>) {
  return runEffectBoundary(program)
}

/**
 * Starts a query in a loader without waiting for it, so a slow list does not hold the page. The
 * page shows the query's own pending and error states, so the loader ignores its failure.
 */
export function startQuery(query: () => Promise<unknown>) {
  return Effect.sync(() => {
    // TanStack Query owns the request and its cancellation after the loader returns.
    void runRouteEffect(
      Effect.tryPromise({
        try: query,
        catch: (cause) => new Cause.UnknownError(cause, "Query prefetch failed"),
      }).pipe(Effect.catch((error) => Effect.logDebug(error.message))),
    )
  })
}
