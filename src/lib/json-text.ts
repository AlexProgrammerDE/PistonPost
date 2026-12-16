import { Schema } from "effect"

/** Encode a value for a JSON sink without throwing for cycles or unsupported input. */
export const encodeJsonText = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown))
