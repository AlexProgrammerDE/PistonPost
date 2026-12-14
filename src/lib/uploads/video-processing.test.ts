import { describe, expect, test } from "bun:test"

import { Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"

import { waitForVideoProcessing } from "./video-processing"

function statuses(...values: string[]) {
  let checks = 0
  const read = Effect.sync(() => ({ status: values[checks++] ?? "processing" }))
  return { read, checks: () => checks }
}

function run<A, E>(effect: Effect.Effect<A, E>) {
  return Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())))
}

describe("waitForVideoProcessing", () => {
  test("waits between checks until the video is ready", async () => {
    const asset = statuses("processing", "processing", "ready")
    await run(
      Effect.gen(function* () {
        const fiber = yield* waitForVideoProcessing(asset.read).pipe(Effect.forkChild)
        yield* TestClock.adjust("5 seconds")
        expect(asset.checks()).toBe(2)
        yield* TestClock.adjust("5 seconds")
        yield* Fiber.join(fiber)
      }),
    )
    expect(asset.checks()).toBe(3)
  })

  test("fails when processing fails", async () => {
    const failure = await run(statuses("failed").read.pipe(waitForVideoProcessing, Effect.flip))
    expect(failure.message).toBe("The video could not be processed.")
  })

  test("gives up after the last attempt", async () => {
    const failure = await run(
      Effect.gen(function* () {
        const fiber = yield* waitForVideoProcessing(statuses().read, { attempts: 2 }).pipe(
          Effect.flip,
          Effect.forkChild,
        )
        yield* TestClock.adjust("10 seconds")
        return yield* Fiber.join(fiber)
      }),
    )
    expect(failure.message).toBe(
      "The video is still processing. Try posting again in a few minutes.",
    )
  })
})
