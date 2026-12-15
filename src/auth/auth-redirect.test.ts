import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createAuthRedirectUrl } from "./auth-redirect"

describe("createAuthRedirectUrl", () => {
  effectTest("wraps a same-origin callback in the BAUI authenticated redirect view", () =>
    Effect.gen(function* () {
      const redirectUrl = yield* createAuthRedirectUrl(
        "https://post.example",
        "https://post.example/api/auth/delete-user/callback?token=secret&callbackURL=%2F",
      )
      const result = new URL(redirectUrl)

      expect(result.origin).toBe("https://post.example")
      expect(result.pathname).toBe("/auth/redirect")
      expect(result.searchParams.get("redirectTo")).toBe(
        "/api/auth/delete-user/callback?token=secret&callbackURL=%2F",
      )
    }),
  )

  effectTest("rejects callbacks on another origin", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        createAuthRedirectUrl(
          "https://post.example",
          "https://attacker.example/api/auth/delete-user/callback?token=secret",
        ),
      )
      expect(error._tag).toBe("AuthRedirectError")
      expect(error.message).toBe("Better Auth callback URLs must use the application origin.")
    }),
  )
})
