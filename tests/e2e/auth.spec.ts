import { Deferred, Effect } from "effect"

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

  test("explains who can request a sign-in code and preserves the edit, resend and sign-up choices", ({
    page,
  }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        // Hold the local answer until the form enters its pending state.
        const sent = yield* Deferred.make<undefined>()
        const release = yield* Deferred.make<undefined>()
        let requests = 0
        yield* Effect.promise(() =>
          page.route("**/api/auth/email-otp/send-verification-otp*", (route) =>
            runNodeTestPromise(
              Effect.gen(function* () {
                requests += 1
                yield* Deferred.succeed(sent, undefined)
                yield* Deferred.await(release)
                yield* Effect.promise(() => route.fulfill({ json: { success: true } }))
              }),
            ),
          ),
        )
        yield* Effect.promise(() => page.goto("/auth/email-otp"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        const account = page.getByRole("region", { name: "Account access" })
        const help = account.getByText("Only existing accounts receive sign-in codes.", {
          exact: false,
        })
        const signup = account.getByRole("link", { name: "Sign up", exact: true })
        yield* Effect.promise(() => expect(help).toBeVisible())
        yield* Effect.promise(() => expect(signup).toHaveAttribute("href", "/auth/sign-up"))
        const email = account.getByLabel("Email", { exact: true })
        yield* Effect.promise(() => email.fill("typo@example.test"))
        const send = account.getByRole("button", { name: "Send code", exact: true })
        yield* Effect.promise(() => send.click())
        yield* Deferred.await(sent).pipe(Effect.timeout("8 seconds"))
        yield* Effect.promise(() => expect(account.locator('button[type="submit"]')).toBeDisabled())
        yield* Deferred.succeed(release, undefined)
        yield* Effect.promise(() =>
          expect(
            account.getByText("Check typo@example.test for a code.", { exact: false }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(account.getByRole("button", { name: /resend/iu })).toBeVisible(),
        )
        yield* Effect.promise(() => expect(signup).toBeVisible())
        yield* Effect.promise(() => expect(help).toBeVisible())
        yield* Effect.promise(() =>
          account.getByRole("button", { name: "Use a different email" }).click(),
        )
        yield* Effect.promise(() => expect(email).toHaveValue("typo@example.test"))
        yield* Effect.promise(() => email.fill("corrected@example.test"))
        yield* Effect.promise(() => send.click())
        yield* Effect.promise(() =>
          expect(
            account.getByText("Check corrected@example.test for a code.", { exact: false }),
          ).toBeVisible(),
        )
        expect(requests).toBe(2)
        yield* Effect.promise(() => signup.click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/auth\/sign-up$/u))
        yield* Effect.promise(() => expect(help).toHaveCount(0))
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
