import { describe, expect } from "bun:test"

import { Effect, Exit, Fiber } from "effect"

import { effectTest } from "@/tests/effect-test"

import { cancelOnAbort } from "./image-upload-client"

const CANCELLED = "The image upload was cancelled."

describe("cancelOnAbort", () => {
  effectTest("interrupts a running upload when the signal aborts", () => {
    // The test drives the signal that the upload client receives from the composer.
    const controller = new AbortController()
    return Effect.gen(function* () {
      let interrupted = false
      const upload = Effect.never.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            interrupted = true
          }),
        ),
      )
      const fiber = yield* cancelOnAbort(upload, controller.signal, CANCELLED).pipe(
        Effect.flip,
        Effect.forkChild,
      )
      yield* Effect.yieldNow
      controller.abort()
      const failure = yield* Fiber.join(fiber)
      expect(failure.message).toBe(CANCELLED)
      expect(interrupted).toBe(true)
    })
  })

  effectTest("does not use a result that arrives after the abort", () => {
    // The test drives the signal that the upload client receives from the composer.
    const controller = new AbortController()
    return Effect.gen(function* () {
      const upload = Effect.sync(() => {
        controller.abort()
        return "asset-1"
      })
      const exit = yield* Effect.exit(cancelOnAbort(upload, controller.signal, CANCELLED))
      expect(Exit.isFailure(exit)).toBe(true)
    })
  })

  effectTest("gives the result when the signal stays open", () => {
    // The test drives the signal that the upload client receives from the composer.
    const controller = new AbortController()
    return Effect.gen(function* () {
      const result = yield* cancelOnAbort(Effect.succeed("asset-1"), controller.signal, CANCELLED)
      expect(result).toBe("asset-1")
    })
  })
})
