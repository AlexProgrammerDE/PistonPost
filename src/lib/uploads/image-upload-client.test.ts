import { describe, expect, test } from "bun:test"

import { Effect, Exit, Fiber } from "effect"

import { cancelOnAbort } from "./image-upload-client"

const CANCELLED = "The image upload was cancelled."

describe("cancelOnAbort", () => {
  test("interrupts a running upload when the signal aborts", async () => {
    const controller = new AbortController()
    let interrupted = false
    const upload = Effect.never.pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          interrupted = true
        }),
      ),
    )
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* cancelOnAbort(upload, controller.signal, CANCELLED).pipe(
          Effect.flip,
          Effect.forkChild,
        )
        yield* Effect.yieldNow
        controller.abort()
        return yield* Fiber.join(fiber)
      }),
    )
    expect(failure.message).toBe(CANCELLED)
    expect(interrupted).toBe(true)
  })

  test("does not use a result that arrives after the abort", async () => {
    const controller = new AbortController()
    const upload = Effect.sync(() => {
      controller.abort()
      return "asset-1"
    })
    const exit = await Effect.runPromiseExit(cancelOnAbort(upload, controller.signal, CANCELLED))
    expect(Exit.isFailure(exit)).toBe(true)
  })

  test("gives the result when the signal stays open", async () => {
    const controller = new AbortController()
    const result = await Effect.runPromise(
      cancelOnAbort(Effect.succeed("asset-1"), controller.signal, CANCELLED),
    )
    expect(result).toBe("asset-1")
  })
})
