import { DateTime } from "effect"

const epoch = DateTime.fromEpochSeconds(0)

/** Translate stored or validated timestamps without rounding through fractional seconds. */
export function dateFromMillis(millis: number) {
  return epoch.pipe(DateTime.addDuration(millis), DateTime.toDateUtc)
}
