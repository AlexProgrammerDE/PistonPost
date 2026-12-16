import { DateTime, Option } from "effect"

/** Expired or malformed invitations must never grant access. */
export function authTimestamp(value: Date | string) {
  const parsed = DateTime.make(value)
  return Option.isSome(parsed) ? parsed.value.epochMilliseconds : Number.NEGATIVE_INFINITY
}

export function formatAuthDate(value: Date | string, options: Intl.DateTimeFormatOptions) {
  const parsed = DateTime.make(value)
  return Option.isSome(parsed) ? DateTime.formatLocal(parsed.value, options) : "–"
}
