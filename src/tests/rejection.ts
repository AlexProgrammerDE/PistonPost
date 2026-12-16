import assert from "node:assert/strict"

import { Cause, Effect, Exit } from "effect"

/**
 * Waits for a Promise that must reject and succeeds with its rejection reason. The test fails
 * when the Promise resolves instead.
 */
export const rejection = Effect.fnUntraced(function* (promise: PromiseLike<unknown>) {
  const exit = yield* Effect.exit(Effect.promise(() => promise))
  if (Exit.isSuccess(exit)) assert.fail("Expected the Promise to reject.")
  return Cause.squash(exit.cause)
})
