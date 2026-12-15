// Bun and Playwright only wait for Promises. Test bodies, hooks and Promise-returning fakes hand
// their Effects to the test runner through this module, so the rest of the test code stays in
// Effect.
import { Cause, Effect, Exit } from "effect"

// Throw the original error when there is one, so the test runner prints its message and stack.
function toError(cause: Cause.Cause<unknown>): Error {
  const error = Cause.squash(cause)
  if (cause.reasons.length === 1 && error instanceof Error) return error
  return new Error(Cause.pretty(cause), { cause })
}

/** Runs an Effect for a test runner. The Promise resolves with the Exit and never rejects. */
export function runTestExit<A, E>(effect: Effect.Effect<A, E>): Promise<Exit.Exit<A, E>> {
  // oxlint-disable-next-line eslint/no-restricted-properties -- Bun and Playwright wait only for Promises, so every Effect test body, hook and fake runs here.
  return Effect.runPromiseExit(effect)
}

/** Resolves with the value of a successful Exit and rejects with the error of a failed one. */
// oxlint-disable-next-line effecttsgo/async-function -- Bun, Playwright and the code under a Promise fake see a failure only when the Promise rejects.
export async function exitValue<A>(exit: Promise<Exit.Exit<A, unknown>>): Promise<A> {
  const result = await exit
  if (Exit.isSuccess(result)) return result.value
  throw toError(result.cause)
}

/**
 * Runs an Effect where a test runner or the code under test needs a Promise, such as a Playwright
 * test body or a fake SDK method. A failure rejects with the original error.
 */
export function runTestPromise<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
  return effect.pipe(runTestExit, exitValue)
}
