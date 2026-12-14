import { describe, expect } from "bun:test"

import { Effect, Result } from "effect"

import { effectTest } from "@/tests/effect-test"

import { transitionMediaStatus } from "./media-state"

describe("media state", () => {
  effectTest("allows forward progress and idempotent webhook delivery", () =>
    Effect.gen(function* () {
      const processing = yield* transitionMediaStatus("uploading", "processing")
      expect(processing).toBe("processing")
      const ready = yield* transitionMediaStatus("ready", "ready")
      expect(ready).toBe("ready")
    }),
  )

  effectTest("does not resurrect deleted or failed media", () =>
    Effect.gen(function* () {
      const deleted = yield* transitionMediaStatus("deleted", "ready").pipe(Effect.result)
      const failed = yield* transitionMediaStatus("failed", "processing").pipe(Effect.result)
      expect(Result.isFailure(deleted)).toBe(true)
      expect(Result.isFailure(failed)).toBe(true)
    }),
  )
})
