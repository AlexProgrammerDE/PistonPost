import { Effect, Schema } from "effect"
import { Base64Url } from "effect/encoding"

import { dateFromMillis } from "@/lib/epoch-date"

import { InvalidCursorError } from "./errors"
import type { PublicPostCursor } from "./model"

// JavaScript dates cover 8.64e15 milliseconds on either side of the epoch. A larger value would
// decode to an Invalid Date and silently match no posts instead of failing as a bad cursor.
const MAX_DATE_MILLISECONDS = 8.64e15

const encodedCursorSchema = Schema.Struct({
  publishedAt: Schema.Finite.check(Schema.isInt())
    .check(Schema.isGreaterThanOrEqualTo(-MAX_DATE_MILLISECONDS))
    .check(Schema.isLessThanOrEqualTo(MAX_DATE_MILLISECONDS)),
  id: Schema.String,
})

const encodeCursor = Schema.encodeEffect(Schema.fromJsonString(encodedCursorSchema))

export function encodePublicPostCursor(cursor: PublicPostCursor) {
  return encodeCursor({ publishedAt: cursor.publishedAt.getTime(), id: cursor.id }).pipe(
    Effect.map((json) => Base64Url.encode(json)),
  )
}

export function decodePublicPostCursor(value: string) {
  return Effect.fromResult(Base64Url.decodeString(value)).pipe(
    Effect.mapError(() =>
      InvalidCursorError.make({ reason: "The cursor is not valid base64 JSON." }),
    ),
    Effect.flatMap((json) =>
      Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(json).pipe(
        Effect.mapError(() =>
          InvalidCursorError.make({ reason: "The cursor is not valid base64 JSON." }),
        ),
      ),
    ),
    Effect.flatMap(
      Schema.decodeUnknownEffect(encodedCursorSchema, {
        onExcessProperty: "error",
      }),
    ),
    Effect.mapBoth({
      onSuccess: ({ id, publishedAt }) => ({
        id,
        publishedAt: dateFromMillis(publishedAt),
      }),
      onFailure: (error) =>
        Schema.is(InvalidCursorError)(error)
          ? error
          : InvalidCursorError.make({ reason: "The cursor has an invalid shape." }),
    }),
  )
}
