import { describe, expect, test } from "bun:test"

import { isNotFound, isRedirect } from "@tanstack/react-router"
import { Cause, Effect, Exit } from "effect"

import { loadOwned } from "./owned-route-failure"
import { ServerFunctionClientError } from "./server-function-error"

function rejectWith(error: unknown): Promise<never> {
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- server function failures can arrive as plain objects.
  return Promise.reject(error)
}

function failureOf(error: unknown) {
  return loadOwned(() => rejectWith(error), "/post/abc/edit").pipe(Effect.flip, Effect.runPromise)
}

describe("loadOwned", () => {
  test("returns the loaded item", async () => {
    expect(await Effect.runPromise(loadOwned(() => Promise.resolve("post"), "/"))).toBe("post")
  })

  test("sends a signed-out visitor to sign-in and back to the page", async () => {
    const failure = await failureOf({ code: "UNAUTHENTICATED", message: "Sign in to continue." })
    expect(isRedirect(failure)).toBe(true)
    expect(JSON.stringify(failure)).toContain("/post/abc/edit")
  })

  test.each([
    ["missing", { code: "NOT_FOUND" as const, message: "The post was not found." }],
    ["someone else's", { code: "FORBIDDEN" as const, message: "Not yours." }],
  ])("shows not found for a %s item, from the server or the browser", async (_case, details) => {
    expect(isNotFound(await failureOf(details))).toBe(true)
    expect(isNotFound(await failureOf(new ServerFunctionClientError(details)))).toBe(true)
  })

  test("passes other failures through", async () => {
    const failure = new TypeError("Failed to fetch")
    const exit = await Effect.runPromiseExit(loadOwned(() => rejectWith(failure), "/"))
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(failure)
  })
})
