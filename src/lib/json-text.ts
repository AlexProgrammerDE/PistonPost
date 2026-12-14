import { Result, Schema } from "effect"

const encodeJson = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown))

/** Writes plain data as JSON text. Data that JSON cannot hold, such as a cycle, throws. */
export function jsonText(value: unknown) {
  return Result.getOrThrow(encodeJson(value))
}
