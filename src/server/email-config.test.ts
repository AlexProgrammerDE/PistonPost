import { describe, expect } from "bun:test"

import { Effect, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { readUnsubscribeKeyring } from "./email-config"

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

function readFailure(value: string) {
  return readUnsubscribeKeyring(value).pipe(Effect.flip)
}

describe("email configuration", () => {
  effectTest("retains old unsubscribe keys while selecting one current signing key", () =>
    Effect.gen(function* () {
      const current = "current-email-signing-key-with-at-least-32-characters"
      const previous = "previous-email-signing-key-with-at-least-32-characters"

      const keyring = yield* encodeJson({ current, previous: [previous, current] }).pipe(
        Effect.flatMap(readUnsubscribeKeyring),
      )

      expect(keyring).toEqual({ current, verificationKeys: [current, previous] })
    }),
  )

  effectTest("rejects missing, short and malformed signing keys", () =>
    Effect.gen(function* () {
      const missing = yield* readFailure("  ")
      expect(missing).toHaveProperty("message", expect.stringContaining("unavailable"))
      const short = yield* readFailure("too-short")
      expect(short).toHaveProperty("message", expect.stringContaining("at least 32 characters"))
      const malformed = yield* readFailure('{"current":"short"}')
      expect(malformed).toHaveProperty("message", expect.stringContaining("not a valid keyring"))
    }),
  )
})
