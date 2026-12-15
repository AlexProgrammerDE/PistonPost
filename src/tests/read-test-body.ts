import { Effect, Schema } from "effect"

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError creates the base class.
class TestBodyReadError extends Schema.TaggedError<
  TestBodyReadError,
  { readonly brand: unique symbol }
>()("TestBodyReadError", { cause: Schema.Unknown }) {}

/** Keep rejected body reads in the test's error channel, including the original cause. */
export function readTestBody<A>(read: () => PromiseLike<A>) {
  return Effect.tryPromise({ try: read, catch: (cause) => TestBodyReadError.make({ cause }) })
}
