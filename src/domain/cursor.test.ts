import { describe, expect, it } from "bun:test"

import { Effect } from "effect"
import { Base64Url } from "effect/encoding"

import { effectTest, runEffectTest } from "@/tests/effect-test"

import { decodePublicPostCursor, encodePublicPostCursor } from "./cursor"

describe("public post cursors", () => {
  effectTest("round trips a published timestamp and stable ID", () =>
    Effect.gen(function* () {
      const cursor = { id: "01K123", publishedAt: new Date("2026-01-02T03:04:05.000Z") }
      const decoded = yield* decodePublicPostCursor(encodePublicPostCursor(cursor))

      expect(decoded).toEqual(cursor)
    }),
  )

  effectTest("rejects malformed cursors", () =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(decodePublicPostCursor("not-a-cursor"))
      expect(result._tag).toBe("Failure")
    }),
  )

  it.each([8.64e15 + 1, -8.64e15 - 1, 1e300, 1.5])(
    "rejects a timestamp that is not a valid date in milliseconds: %p",
    (publishedAt) =>
      runEffectTest(() =>
        Effect.gen(function* () {
          const value = Base64Url.encode(JSON.stringify({ publishedAt, id: "01K123" }))
          const result = yield* Effect.exit(decodePublicPostCursor(value))
          expect(result._tag).toBe("Failure")
        }),
      ),
  )

  effectTest("accepts the largest valid date", () =>
    Effect.gen(function* () {
      const cursor = { id: "01K123", publishedAt: new Date(8.64e15) }
      const decoded = yield* decodePublicPostCursor(encodePublicPostCursor(cursor))
      expect(decoded).toEqual(cursor)
    }),
  )
})
