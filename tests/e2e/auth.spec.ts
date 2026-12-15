import { Effect } from "effect"

import { runNodeTestPromise } from "../../src/tests/run-test-effect"
import { expect, test } from "./fixtures/production-hosts"

test.describe("authentication", () => {
  test("redirects protected settings before rendering and preserves the return path", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        const response = yield* Effect.promise(() => page.goto("/settings/security"))

        const location = new URL(page.url())
        expect(location.pathname).toBe("/auth/sign-in")
        expect(location.searchParams.get("redirectTo")).toBe("/settings/security")

        const protectedRequest = response?.request().redirectedFrom()
        expect(protectedRequest && new URL(protectedRequest.url()).pathname).toBe(
          "/settings/security",
        )
        const protectedResponse =
          protectedRequest === null || protectedRequest === undefined
            ? null
            : yield* Effect.promise(() => protectedRequest.response())
        expect(protectedResponse?.status()).toBe(307)
        yield* Effect.promise(() =>
          expect(page.getByRole("region", { name: "Account access" })).toBeVisible(),
        )
      }),
    ))

  test("removes unsafe return destinations before rendering auth UI", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          page.goto("/auth/sign-in?redirectTo=https%3A%2F%2Fexample.com%2Faccount"),
        )

        const location = new URL(page.url())
        expect(location.pathname).toBe("/auth/sign-in")
        expect(location.searchParams.has("redirectTo")).toBe(false)
        yield* Effect.promise(() =>
          expect(page.getByRole("region", { name: "Account access" })).toBeVisible(),
        )
      }),
    ))

  test("offers password, email-code, and recovery entry points", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() => page.goto("/auth/sign-in"))

        const accountAccess = page.getByRole("region", { name: "Account access" })
        yield* Effect.promise(() =>
          expect(accountAccess.getByLabel("Username or email")).toHaveAttribute(
            "placeholder",
            "your-name or you@example.com",
          ),
        )
        yield* Effect.promise(() =>
          expect(
            accountAccess.getByRole("textbox", { name: "Password", exact: true }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(
            accountAccess.getByRole("link", { name: "Continue with email code" }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(accountAccess.getByRole("link", { name: "Continue with Magic Link" })).toHaveCount(
            0,
          ),
        )
        yield* Effect.promise(() =>
          expect(accountAccess.getByRole("link", { name: /forgot/iu })).toBeVisible(),
        )

        yield* Effect.promise(() => page.goto("/auth/email-otp"))
        yield* Effect.promise(() =>
          expect(accountAccess.getByRole("button", { name: /send code/iu })).toBeVisible(),
        )

        yield* Effect.promise(() => page.goto("/auth/forgot-password"))
        yield* Effect.promise(() =>
          expect(accountAccess.getByRole("button", { name: /send code/iu })).toBeVisible(),
        )
      }),
    ))

  test("renders a complete registration form with CAPTCHA", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() => page.goto("/auth/sign-up"))

        const accountAccess = page.getByRole("region", { name: "Account access" })
        yield* Effect.promise(() =>
          expect(accountAccess.getByLabel("Name", { exact: true })).toBeVisible(),
        )
        yield* Effect.promise(() => expect(accountAccess.getByLabel("Username")).toBeVisible())
        yield* Effect.promise(() => expect(accountAccess.getByLabel("Email")).toBeVisible())
        yield* Effect.promise(() =>
          expect(accountAccess.getByLabel("Password", { exact: true })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(accountAccess.getByLabel(/confirm password/iu)).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(accountAccess.getByRole("group", { name: "Human verification" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(accountAccess.getByRole("button", { name: "Sign up" })).toBeVisible(),
        )
      }),
    ))

  test("keeps auth responses out of public caches", ({ request }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        const response = yield* Effect.promise(() => request.get("/api/auth/get-session"))

        expect(response.headers()["cache-control"]).toContain("private")
        expect(response.headers()["cache-control"]).toContain("no-store")
        expect(response.headers()["vary"]).toContain("Cookie")
      }),
    ))
})
