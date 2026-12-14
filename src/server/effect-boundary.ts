import { Effect } from "effect"

/**
 * Server code leaves Effect only here: in the Worker fetch, queue and scheduled handlers, in
 * Workflow runs and steps, in Better Auth callbacks, at TanStack server function and server route
 * boundaries, and for Worker background work. A failure rejects the promise with the failure
 * itself, and a defect with the thrown value.
 */
export function runServerBoundary<Success, Failure>(
  effect: Effect.Effect<Success, Failure>,
  options?: { readonly signal?: AbortSignal },
) {
  // oxlint-disable-next-line eslint/no-restricted-properties -- Workers, Workflows, Better Auth and TanStack Start call server code with Promise-based handlers; this is their single boundary.
  return Effect.runPromise(effect, options)
}
