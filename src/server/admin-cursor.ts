import { and, eq, gt, lt, or, type SQL } from "drizzle-orm"
import { DateTime, Effect, Option, Schema, SchemaGetter, SchemaIssue } from "effect"

import { invalidInputFailure } from "@/server/server-function-failure"

/** A position in an administration list: the last row's creation time and ID. */
const adminCursor = Schema.Struct({
  createdAt: Schema.Unknown.pipe(
    Schema.decodeTo(Schema.Date, {
      decode: SchemaGetter.transformEffect((value) => {
        // Older cursors may hold a number, null or a boolean, which coerce to epoch milliseconds.
        const input =
          value instanceof Date || typeof value === "string" || typeof value === "number"
            ? Option.some(value)
            : value === null || typeof value === "boolean"
              ? Option.some(Number(value))
              : Option.none()
        return input.pipe(
          Option.flatMap((timestamp) => DateTime.make(timestamp)),
          Option.map(DateTime.toDateUtc),
          Effect.fromOption,
          Effect.mapError(() => new SchemaIssue.InvalidValue({ message: "Invalid date" })),
        )
      }),
      encode: SchemaGetter.passthrough(),
    }),
  ),
  id: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(128)),
})

/** Reads a cursor that `encodeAdminCursor` made. A missing cursor starts at the first page. */
export function decodeAdminCursor(value: string | undefined) {
  if (!value) return Effect.undefined
  return Effect.try({
    try: () => atob(value),
    catch: () => invalidInputFailure("The administration cursor is invalid."),
  }).pipe(
    Effect.flatMap((json) =>
      Schema.decodeEffect(Schema.fromJsonString(adminCursor), { errors: "all" })(json).pipe(
        Effect.mapError(() => invalidInputFailure("The administration cursor is invalid.")),
      ),
    ),
  )
}

const encodeAdminCursorJson = Schema.encodeEffect(Schema.fromJsonString(adminCursor))

/** Encodes the position after a row as an opaque cursor string. */
export function encodeAdminCursor(value: (typeof adminCursor)["Type"]) {
  return encodeAdminCursorJson(value).pipe(Effect.orDie, Effect.map(btoa))
}

/** Selects the rows after the cursor in the list order. */
export function adminCursorCondition(
  createdAt: Parameters<typeof eq>[0],
  id: Parameters<typeof eq>[0],
  cursor: (typeof adminCursor)["Type"] | undefined,
  direction: "asc" | "desc",
): SQL | undefined {
  if (!cursor) return undefined
  const compareDate =
    direction === "desc" ? lt(createdAt, cursor.createdAt) : gt(createdAt, cursor.createdAt)
  const compareId = direction === "desc" ? lt(id, cursor.id) : gt(id, cursor.id)
  return or(compareDate, and(eq(createdAt, cursor.createdAt), compareId))
}
