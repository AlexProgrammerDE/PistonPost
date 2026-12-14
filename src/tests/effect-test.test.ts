import { expect, test } from "bun:test"

import { Context, Effect, Fiber, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"

import { effectTest, runEffectTest } from "@/tests/effect-test"

class Greeting extends Context.Service<Greeting, string>()(
  "pistonpost/tests/effect-test.test/Greeting",
) {}

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
class Boom extends Schema.TaggedError<Boom, { readonly brand: unique symbol }>()("Boom", {
  message: Schema.String,
}) {}

test("runs finalizers after the test body", async () => {
  const events: string[] = []
  await runEffectTest(() =>
    Effect.acquireRelease(
      Effect.sync(() => events.push("acquire")),
      () => Effect.sync(() => events.push("release")),
    ).pipe(Effect.andThen(Effect.sync(() => events.push("use")))),
  )
  expect(events).toStrictEqual(["acquire", "use", "release"])
})

test("rejects with the original error and its message", async () => {
  const failure = await runEffectTest(() =>
    Effect.fail(Boom.make({ message: "the upload is missing" })),
  ).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(Boom)
  expect(failure).toHaveProperty("message", "the upload is missing")
})

test("reports every error when the cause holds several", async () => {
  const failure = await runEffectTest(() =>
    Effect.fail(Boom.make({ message: "first failure" })).pipe(
      Effect.ensuring(Effect.die(new Error("second failure"))),
    ),
  ).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(Error)
  expect(failure).not.toBeInstanceOf(Boom)
  expect(failure).toHaveProperty("message", expect.stringContaining("first failure"))
  expect(failure).toHaveProperty("message", expect.stringContaining("second failure"))
})

const interrupted: string[] = []

test("interrupts the body when the test ends first", () => {
  // Bun ends a timed-out test without waiting for its body, like this test does.
  void runEffectTest(() =>
    Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted.push("body")))),
  )
})

test("ran the finalizers of the ended test", () => {
  expect(interrupted).toStrictEqual(["body"])
})

effectTest(
  "provides the layer and the test clock",
  () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.sleep("1 hour").pipe(Effect.andThen(Greeting)))
      yield* TestClock.adjust("1 hour")
      const greeting = yield* Fiber.join(fiber)
      expect(greeting).toBe("hello")
    }),
  { layer: Layer.succeed(Greeting)("hello"), testServices: true },
)

effectTest.skip("does not run skipped tests", () => Effect.die(new Error("skipped test ran")))
