import { describe, expect } from "bun:test"

import { Effect, Schema } from "effect"
import { Base64Url } from "effect/encoding"

import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { decodePublicPostCursor, encodePublicPostCursor } from "./cursor"

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

describe("public post cursors", () => {
  effectTest("round trips a published timestamp and stable ID", () =>
    Effect.gen(function* () {
      const cursor = { id: "01K123", publishedAt: utcDate("2026-01-02T03:04:05.000Z") }
      const encoded = yield* encodePublicPostCursor(cursor)
      const decoded = yield* decodePublicPostCursor(encoded)

      expect(decoded).toEqual(cursor)
    }),
  )

  effectTest("rejects malformed cursors", () =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(decodePublicPostCursor("not-a-cursor"))
      expect(result._tag).toBe("Failure")
    }),
  )

  effectTest.each([8.64e15 + 1, -8.64e15 - 1, 1e300, 1.5])(
    "rejects a timestamp that is not a valid date in milliseconds: %p",
    (publishedAt) =>
      Effect.gen(function* () {
        const json = yield* encodeJson({ publishedAt, id: "01K123" })
        const value = Base64Url.encode(json)
        const result = yield* Effect.exit(decodePublicPostCursor(value))
        expect(result._tag).toBe("Failure")
      }),
  )

  effectTest("accepts the largest valid date", () =>
    Effect.gen(function* () {
      const cursor = { id: "01K123", publishedAt: utcDate(8.64e15) }
      const encoded = yield* encodePublicPostCursor(cursor)
      const decoded = yield* decodePublicPostCursor(encoded)
      expect(decoded).toEqual(cursor)
    }),
  )
})

effectTest("preserves pre-epoch timestamps and subsecond precision", () =>
  Effect.gen(function* () {
    for (const milliseconds of [-1, 1_767_225_600_001, 8_639_999_999_999_999]) {
      const cursor = { id: "01K123", publishedAt: utcDate(milliseconds) }
      const encoded = yield* encodePublicPostCursor(cursor)
      const decoded = yield* decodePublicPostCursor(encoded)
      expect(decoded.publishedAt.getTime()).toBe(milliseconds)
    }
  }),
)
