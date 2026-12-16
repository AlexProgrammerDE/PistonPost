import assert from "node:assert/strict"

import { DateTime, Effect, Option } from "effect"

/** A fixed fixture `Date`, for example `utcDate("2026-01-01T00:00:00.000Z")`. */
export function utcDate(input: DateTime.DateTime.Input): Date {
  const parsed = DateTime.make(input)
  assert.ok(Option.isSome(parsed), "Invalid fixture date")
  return DateTime.toDateUtc(parsed.value)
}

/** The current time as a `Date`. It reads the `Clock`, so `TestClock` controls it. */
export const currentDate: Effect.Effect<Date> = DateTime.now.pipe(Effect.map(DateTime.toDateUtc))

/**
 * Waits one timer tick on the real clock, so pending promise callbacks and fibers on the
 * default scheduler, such as atom effects, run first.
 */
export const settle: Effect.Effect<void> = Effect.sleep("1 millis")
