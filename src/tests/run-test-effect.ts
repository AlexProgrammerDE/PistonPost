// Bun and Playwright only wait for Promises. Test bodies, hooks and Promise-returning fakes hand
// their Effects to the test runner through this module, so the rest of the test code stays in
// Effect.
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Cause, Effect, type Exit, Layer, type Scope } from "effect"

// Throw the original error when there is one, so the test runner prints its message and stack.
function toError(cause: Cause.Cause<unknown>): Error {
  const error = Cause.squash(cause)
  if (cause.reasons.length === 1 && error instanceof Error) return error
  return new Error(Cause.pretty(cause), { cause })
}

/** The single place where an Effect becomes a Promise for Bun, Playwright or a Promise fake. */
function runForTestRunner<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
  // oxlint-disable-next-line eslint/no-restricted-properties -- Bun and Playwright wait only for Promises, so every Effect test body, hook and fake runs here.
  return Effect.runPromise(effect)
}

/** SDK and server fakes must preserve plain failure objects as well as Error instances. */
export function failedRequest(error: object): Promise<never> {
  return runForTestRunner(Effect.fail(error))
}

/** Runs an Effect for a test runner. The Promise resolves with the Exit and never rejects. */
export function runTestExit<A, E>(effect: Effect.Effect<A, E>): Promise<Exit.Exit<A, E>> {
  return effect.pipe(Effect.exit, runForTestRunner)
}

/**
 * Runs an Effect where a test runner or the code under test needs a Promise, such as a Playwright
 * test body or a fake SDK method. A failure rejects with the original error.
 */
export function runTestPromise<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
  return effect.pipe(
    Effect.catchCause((cause) => cause.pipe(toError, Effect.fail)),
    runForTestRunner,
  )
}

/** Resolves with the value of a successful Exit and rejects with the error of a failed one. */
export function exitValue<A, E>(exit: Promise<Exit.Exit<A, E>>): Promise<A> {
  return Effect.promise(() => exit).pipe(Effect.flatten, runTestPromise)
}

/**
 * Runs a Playwright test body. The body runs in a scope that closes when it ends and gets the
 * Node platform services, such as `FileSystem` and `Path`.
 */
export function runNodeTestPromise<A, E>(
  effect: Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>,
): Promise<A> {
  return Layer.build(NodeServices.layer).pipe(
    Effect.flatMap((services) => Effect.provideContext(effect, services)),
    Effect.scoped,
    runTestPromise,
  )
}
