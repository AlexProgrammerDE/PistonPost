import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { readUnsubscribeKeyring } from "./email-config"

function readFailure(value: string) {
  return readUnsubscribeKeyring(value).pipe(Effect.flip)
}

describe("email configuration", () => {
  effectTest("retains old unsubscribe keys while selecting one current signing key", () =>
    Effect.gen(function* () {
      const current = "current-email-signing-key-with-at-least-32-characters"
      const previous = "previous-email-signing-key-with-at-least-32-characters"

      const keyring = yield* readUnsubscribeKeyring(
        JSON.stringify({ current, previous: [previous, current] }),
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
