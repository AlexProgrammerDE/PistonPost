import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { requireEmailBinding } from "./email-binding"

describe("requireEmailBinding", () => {
  effectTest("rejects environments without email delivery", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(requireEmailBinding({}))
      expect(error._tag).toBe("EmailBindingError")
      expect(error.message).toBe("Email delivery is not configured for this environment.")
    }),
  )

  effectTest("returns the configured binding", () =>
    Effect.gen(function* () {
      const binding = { send: () => Promise.resolve({ messageId: "test-message" }) }

      const required = yield* requireEmailBinding({ EMAIL: binding })
      expect(required).toBe(binding)
    }),
  )
})
