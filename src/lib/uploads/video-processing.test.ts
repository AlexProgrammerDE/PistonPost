import { describe, expect } from "bun:test"

import { Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"

import { effectTest } from "@/tests/effect-test"

import { waitForVideoProcessing } from "./video-processing"

function statuses(...values: string[]) {
  let checks = 0
  const read = Effect.sync(() => ({ status: values[checks++] ?? "processing" }))
  return { read, checks: () => checks }
}

describe("waitForVideoProcessing", () => {
  effectTest(
    "waits between checks until the video is ready",
    () =>
      Effect.gen(function* () {
        const asset = statuses("processing", "processing", "ready")
        const fiber = yield* waitForVideoProcessing(asset.read).pipe(Effect.forkChild)
        yield* TestClock.adjust("5 seconds")
        expect(asset.checks()).toBe(2)
        yield* TestClock.adjust("5 seconds")
        yield* Fiber.join(fiber)
        expect(asset.checks()).toBe(3)
      }),
    { testServices: true },
  )

  effectTest(
    "fails when processing fails",
    () =>
      Effect.gen(function* () {
        const failure = yield* statuses("failed").read.pipe(waitForVideoProcessing, Effect.flip)
        expect(failure.message).toBe("The video could not be processed.")
      }),
    { testServices: true },
  )

  effectTest(
    "gives up after the last attempt",
    () =>
      Effect.gen(function* () {
        const fiber = yield* waitForVideoProcessing(statuses().read, { attempts: 2 }).pipe(
          Effect.flip,
          Effect.forkChild,
        )
        yield* TestClock.adjust("10 seconds")
        const failure = yield* Fiber.join(fiber)
        expect(failure.message).toBe(
          "The video is still processing. Try posting again in a few minutes.",
        )
      }),
    { testServices: true },
  )
})
