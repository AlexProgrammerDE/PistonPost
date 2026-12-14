import { describe, expect, it } from "bun:test"

import { Effect } from "effect"

import { readUnsubscribeKeyring } from "./email-config"

function read(value: string) {
  return Effect.runPromise(readUnsubscribeKeyring(value))
}

describe("email configuration", () => {
  it("retains old unsubscribe keys while selecting one current signing key", async () => {
    const current = "current-email-signing-key-with-at-least-32-characters"
    const previous = "previous-email-signing-key-with-at-least-32-characters"

    const keyring = await Effect.runPromise(
      readUnsubscribeKeyring(JSON.stringify({ current, previous: [previous, current] })),
    )

    expect(keyring).toEqual({ current, verificationKeys: [current, previous] })
  })

  it("rejects missing, short and malformed signing keys", () => {
    expect(read("  ")).rejects.toThrow("unavailable")
    expect(read("too-short")).rejects.toThrow("at least 32 characters")
    expect(read('{"current":"short"}')).rejects.toThrow("not a valid keyring")
  })
})
