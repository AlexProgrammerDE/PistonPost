import { describe, expect, test } from "bun:test"

import { isNotFound, isRedirect } from "@tanstack/react-router"
import { Cause, Effect, Exit, Schema } from "effect"

import { effectTest, runEffectTest } from "@/tests/effect-test"

import { loadOwned } from "./owned-route-failure"
import { ServerFunctionClientError } from "./server-function-error"

function rejectWith(error: unknown): Promise<never> {
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- server function failures can arrive as plain objects.
  return Promise.reject(error)
}

function failureOf(error: unknown) {
  return loadOwned(() => rejectWith(error), "/post/abc/edit").pipe(Effect.flip)
}

describe("loadOwned", () => {
  effectTest("returns the loaded item", () =>
    Effect.gen(function* () {
      const item = yield* loadOwned(() => Promise.resolve("post"), "/")
      expect(item).toBe("post")
    }),
  )

  effectTest("sends a signed-out visitor to sign-in and back to the page", () =>
    Effect.gen(function* () {
      const failure = yield* failureOf({ code: "UNAUTHENTICATED", message: "Sign in to continue." })
      expect(isRedirect(failure)).toBe(true)
      const json = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(failure)
      expect(json).toContain("/post/abc/edit")
    }),
  )

  test.each([
    ["missing", { code: "NOT_FOUND" as const, message: "The post was not found." }],
    ["someone else's", { code: "FORBIDDEN" as const, message: "Not yours." }],
  ])("shows not found for a %s item, from the server or the browser", (_case, details) =>
    runEffectTest(() =>
      Effect.gen(function* () {
        const serverFailure = yield* failureOf(details)
        const browserFailure = yield* failureOf(new ServerFunctionClientError(details))
        expect(isNotFound(serverFailure)).toBe(true)
        expect(isNotFound(browserFailure)).toBe(true)
      }),
    ),
  )

  effectTest("passes other failures through", () =>
    Effect.gen(function* () {
      const failure = new TypeError("Failed to fetch")
      const exit = yield* Effect.exit(loadOwned(() => rejectWith(failure), "/"))
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(failure)
    }),
  )
})
