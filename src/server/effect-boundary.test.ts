import { describe, expect, test } from "bun:test"

import { Effect } from "effect"

import { NotFoundError } from "@/domain/errors"

import { runServerBoundary } from "./effect-boundary"

async function rejection(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("Expected the boundary to reject.")
}

describe("server Effect boundary", () => {
  test("resolves with the program's value", async () => {
    expect(await runServerBoundary(Effect.succeed("done"))).toBe("done")
  })

  test("rejects with the failure itself", async () => {
    const failure = NotFoundError.make({ entity: "post", id: "post-1" })

    expect(await failure.pipe(Effect.fail, runServerBoundary, rejection)).toBe(failure)
  })

  test("rejects with the thrown value of a defect", async () => {
    const defect = new Error("unexpected")

    expect(await Effect.die(defect).pipe(runServerBoundary, rejection)).toBe(defect)
  })

  test("interrupts the program when the signal aborts", async () => {
    const controller = new AbortController()
    let finalized = false
    const result = runServerBoundary(
      Effect.never.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            finalized = true
          }),
        ),
      ),
      { signal: controller.signal },
    )

    controller.abort()

    await rejection(result)
    expect(finalized).toBe(true)
  })
})
