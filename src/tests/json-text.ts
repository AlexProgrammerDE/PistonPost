import assert from "node:assert/strict"

import { Result } from "effect"

import { encodeJsonText } from "@/lib/json-text"

/** The fixture must serialize before a request or privacy assertion is meaningful. */
export function jsonText(value: unknown) {
  const result = encodeJsonText(value)
  assert.ok(Result.isSuccess(result), "Invalid JSON test fixture")
  return result.success
}
