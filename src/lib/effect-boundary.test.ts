import { describe, expect } from "bun:test"

import { Effect, Exit, Scope } from "effect"

import { NotFoundError } from "@/domain/errors"
import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import { failedRequest } from "@/tests/run-test-effect"

import { runEffectBoundary } from "./effect-boundary"

describe("Effect boundary", () => {
  effectTest("resolves with the program's value", () =>
    Effect.gen(function* () {
      const value = yield* Effect.promise(() => runEffectBoundary(Effect.succeed("done")))
      expect(value).toBe("done")
    }),
  )

  effectTest("rejects with the failure itself", () =>
    Effect.gen(function* () {
      const failure = NotFoundError.make({ entity: "post", id: "post-1" })

      const rejected = yield* failure.pipe(Effect.fail, runEffectBoundary, rejection)
      expect(rejected).toBe(failure)
    }),
  )

  effectTest("rejects with the thrown value of a defect", () =>
    Effect.gen(function* () {
      const defect = new Error("unexpected")

      const rejected = yield* Effect.promise(() => failedRequest(defect)).pipe(
        runEffectBoundary,
        rejection,
      )
      expect(rejected).toBe(defect)
    }),
  )

  effectTest("interrupts the program when the signal aborts", () =>
    Effect.gen(function* () {
      const request = yield* Scope.make()
      const signal = yield* Effect.abortSignal.pipe(Scope.provide(request))
      let finalized = false
      const result = runEffectBoundary(
        Effect.never.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              finalized = true
            }),
          ),
        ),
        { signal },
      )

      yield* Scope.close(request, Exit.void)

      yield* rejection(result)
      expect(finalized).toBe(true)
    }),
  )
})
