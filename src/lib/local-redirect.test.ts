import { describe, expect, it } from "bun:test"

import { Effect, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { authSearchSchema, safeLocalRedirect } from "./local-redirect"

describe("safeLocalRedirect", () => {
  effectTest("accepts auth pages without a redirect search parameter", () =>
    Effect.gen(function* () {
      const decode = Schema.decodeEffect(authSearchSchema)
      const empty = yield* decode({})
      expect(empty).toEqual({})
      const undefinedRedirect = yield* decode({ redirectTo: undefined })
      expect(undefinedRedirect).toEqual({ redirectTo: undefined })

      const validator = Schema.toStandardSchemaV1(authSearchSchema)
      const validated = yield* Effect.promise(() =>
        Promise.resolve(validator["~standard"].validate({})),
      )
      expect(validated).toEqual({ value: {} })
    }),
  )

  it("preserves local paths with search and hash values", () => {
    expect(safeLocalRedirect("/settings/security?panel=sessions#current")).toBe(
      "/settings/security?panel=sessions#current",
    )
  })

  it("normalizes local paths without accepting another origin", () => {
    expect(safeLocalRedirect("/following/../posts")).toBe("/posts")
    expect(safeLocalRedirect("https://example.com/settings")).toBeUndefined()
    expect(safeLocalRedirect("//example.com/settings")).toBeUndefined()
    expect(safeLocalRedirect(String.raw`/\example.com/settings`)).toBeUndefined()
    expect(safeLocalRedirect("/.//evil.com")).toBeUndefined()
    expect(safeLocalRedirect("/..//evil.com/settings")).toBeUndefined()
    expect(safeLocalRedirect("/posts/..//evil.com")).toBeUndefined()
  })

  it("rejects auth loops and malformed values", () => {
    expect(safeLocalRedirect("/auth/sign-in")).toBeUndefined()
    expect(safeLocalRedirect(123)).toBeUndefined()
    expect(safeLocalRedirect("/".repeat(2049))).toBeUndefined()
  })

  it("allows one validated handoff through the authenticated redirect view", () => {
    const callback = "/api/auth/delete-user/callback?token=secret&callbackURL=%2F"
    const handoff = `/auth/redirect?${new URLSearchParams({ redirectTo: callback })}`

    expect(safeLocalRedirect(handoff)).toBe(handoff)
    expect(safeLocalRedirect("/auth/redirect")).toBeUndefined()
    expect(
      safeLocalRedirect(
        `/auth/redirect?${new URLSearchParams({
          redirectTo: "/auth/redirect?redirectTo=%2Fsettings",
        })}`,
      ),
    ).toBeUndefined()
    expect(
      safeLocalRedirect(
        `/auth/redirect?${new URLSearchParams({
          redirectTo: "https://example.com/settings",
        })}`,
      ),
    ).toBeUndefined()
  })

  effectTest("drops invalid redirect search values", () =>
    Effect.gen(function* () {
      const decode = Schema.decodeEffect(authSearchSchema, { errors: "all" })
      const otherOrigin = yield* decode({ redirectTo: "https://example.com" })
      expect(otherOrigin).toEqual({ redirectTo: undefined })
      const repeated = yield* decode({ redirectTo: ["/settings", "//example.com"] })
      expect(repeated).toEqual({ redirectTo: undefined })
    }),
  )
})
