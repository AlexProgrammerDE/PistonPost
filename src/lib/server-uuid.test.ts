import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { randomUuid } from "./server-uuid"

describe("randomUuid", () => {
  effectTest("generates distinct lowercase UUIDv4 strings", () =>
    Effect.gen(function* () {
      const first = yield* randomUuid
      const second = yield* randomUuid

      expect(first).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      )
      expect(second).not.toBe(first)
    }),
  )
})
