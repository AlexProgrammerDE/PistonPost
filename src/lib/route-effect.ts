import { notFound } from "@tanstack/react-router"
import { Effect } from "effect"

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
  return Effect.promise(query).pipe(
    Effect.ignoreCause,
    Effect.forkDetach({ startImmediately: true }),
    Effect.asVoid,
  )
}

/**
 * Shows the not-found page from a component. During render, TanStack Router reads a not-found
 * result only from a thrown `notFound()`, so this is the one place that throws it.
 */
export function renderNotFound(): never {
  // oxlint-disable-next-line effect-native/no-throw -- TanStack Router catches this signal synchronously during React render.
  throw notFound()
}
