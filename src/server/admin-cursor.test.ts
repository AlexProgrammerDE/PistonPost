import { afterAll, beforeAll, describe, expect } from "bun:test"

import { Effect, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { decodeAdminCursor, encodeAdminCursor } from "./admin-cursor"

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

function cursor(value: unknown) {
  return encodeJson(value).pipe(Effect.map(btoa))
}

function decodeCursor(value: unknown) {
  return cursor(value).pipe(Effect.flatMap(decodeAdminCursor))
}

function decodeError(value: string) {
  return decodeAdminCursor(value).pipe(
    Effect.flip,
    Effect.map((failure) => failure.error),
  )
}

describe("administration cursor", () => {
  // A timestamp read as local time would differ from UTC in this zone. Bun applies a new
  // `process.env.TZ` at once, and Effect has no service that sets the process time zone.
  // oxlint-disable-next-line effecttsgo/process-env -- Saves the process time zone, which only process.env.TZ holds, to restore it after the tests.
  const zone = process.env.TZ
  beforeAll(() => {
    // oxlint-disable-next-line effecttsgo/process-env -- Bun changes the process time zone only when process.env.TZ is set.
    process.env.TZ = "America/New_York"
  })
  afterAll(() => {
    // oxlint-disable-next-line effecttsgo/process-env -- Restores the unset process time zone that the tests changed.
    if (zone === undefined) delete process.env.TZ
    // oxlint-disable-next-line effecttsgo/process-env -- Restores the process time zone that the tests changed.
    else process.env.TZ = zone
  })

  effectTest("gives back the row position it encoded", () =>
    Effect.gen(function* () {
      const position = { createdAt: utcDate("2026-03-04T05:06:07.890Z"), id: "post-1" }
      const encoded = yield* encodeAdminCursor(position)
      const decoded = yield* decodeAdminCursor(encoded)

      expect(decoded).toEqual(position)
    }),
  )

  effectTest("starts at the first page without a cursor", () =>
    Effect.gen(function* () {
      const missing = yield* decodeAdminCursor(undefined)
      const empty = yield* decodeAdminCursor("")

      expect(missing).toBeUndefined()
      expect(empty).toBeUndefined()
    }),
  )

  effectTest("reads a timestamp without a time zone as UTC", () =>
    Effect.gen(function* () {
      const decoded = yield* decodeCursor({ createdAt: "2026-03-04T05:06:07", id: "post-1" })

      expect(decoded?.createdAt.toISOString()).toBe("2026-03-04T05:06:07.000Z")
    }),
  )

  effectTest("reads older cursors that hold epoch milliseconds or null", () =>
    Effect.gen(function* () {
      const fromNumber = yield* decodeCursor({ createdAt: 1000, id: "post-1" })
      const fromNull = yield* decodeCursor({ createdAt: null, id: "post-1" })

      expect(fromNumber?.createdAt.toISOString()).toBe("1970-01-01T00:00:01.000Z")
      expect(fromNull?.createdAt.toISOString()).toBe("1970-01-01T00:00:00.000Z")
    }),
  )

  effectTest("rejects an invalid timestamp as an invalid cursor", () =>
    Effect.gen(function* () {
      for (const createdAt of ["not a date", "2026-13-45T00:00:00Z", { at: 1 }]) {
        const error = yield* cursor({ createdAt, id: "post-1" }).pipe(Effect.flatMap(decodeError))
        expect(error).toEqual({
          code: "INVALID_INPUT",
          message: "The administration cursor is invalid.",
          issues: [],
        })
      }
    }),
  )

  effectTest("rejects a cursor that is not Base64 JSON", () =>
    Effect.gen(function* () {
      const notBase64 = yield* decodeError("%%%")
      const notJson = yield* decodeError(btoa("{"))

      expect(notBase64.code).toBe("INVALID_INPUT")
      expect(notJson.code).toBe("INVALID_INPUT")
    }),
  )
})
