import { Effect } from "effect"

/**
 * Code leaves Effect only here, for callers that are not Effect-aware and need a Promise:
 *
 * - on the server: the Worker fetch, queue and scheduled handlers, Workflow runs and steps, Better
 *   Auth callbacks, TanStack server function and server route boundaries, Worker background work,
 *   and the lazy font callback of the social card renderer;
 * - in shared and browser code: TanStack Router loaders, `beforeLoad` and `head`, the TanStack
 *   Start client middleware, TanStack Form `onSubmit`, module loaders for `React.lazy` and
 *   `LazyMotion`, analytics that starts at import or from synchronous callbacks, the image
 *   preparation Web Worker's message listener and the service worker's `ExtendableEvent.waitUntil`.
 *
 * A failure rejects the promise with the failure itself, and a defect with the thrown value.
 */
export function runEffectBoundary<Success, Failure>(
  effect: Effect.Effect<Success, Failure>,
  options?: { readonly signal?: AbortSignal },
) {
  // oxlint-disable-next-line eslint/no-restricted-properties -- The single place where Promise-based framework, Worker and browser callbacks run an Effect.
  return Effect.runPromise(effect, options)
}
