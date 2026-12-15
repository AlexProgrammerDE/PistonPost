import { expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"

effectTest("succeeds with the rejection reason", () =>
  Effect.gen(function* () {
    const reason = new Error("offline")
    const rejected = yield* rejection(Promise.reject(reason))
    expect(rejected).toBe(reason)
  }),
)

effectTest("fails when the Promise resolves", () =>
  Effect.gen(function* () {
    const defect = yield* rejection(Promise.resolve("done")).pipe(
      Effect.catchDefect(Effect.succeed),
    )
    expect(defect).toHaveProperty("message", "Expected the Promise to reject.")
  }),
)
