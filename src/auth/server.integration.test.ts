import { afterEach, describe, expect } from "bun:test"
import assert from "node:assert/strict"

import { eq, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"

import type { Database } from "@/db/database-service"
import * as schema from "@/db/schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "@/db/test-database"
import { isValidUsername } from "@/domain/validation"
import {
  type AdminRolePermissions,
  hasAdminRolePermission,
} from "@/lib/auth/use-admin-role-permission"
import { randomUuid } from "@/lib/server-uuid"
import { effectTest } from "@/tests/effect-test"
import { jsonText } from "@/tests/json-text"
import { runTestPromise } from "@/tests/run-test-effect"
import { currentDate } from "@/tests/test-time"

import { readTestBody } from "../tests/read-test-body"
import { createPistonPostAuthClient } from "./client"
import { initializeUserProfile } from "./profile"
import { createAuth, type AuthenticationEmail } from "./server"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []

/**
 * Runs Better Auth hook programs on the test database. The services are built once, as the
 * production auth instance captures one request's services.
 */
const databaseRunner = Effect.fnUntraced(function* (
  database: ReturnType<typeof createMigratedTestDatabase>,
) {
  const services = yield* Layer.build(testDatabaseLayer(database))
  return <A, E>(program: Effect.Effect<A, E, Database>) =>
    runTestPromise(program.pipe(Effect.provideContext(services)))
})

afterEach(() => {
  for (const database of databases) {
    database.$client.close()
  }
  databases.length = 0
})

const setup = Effect.fnUntraced(function* (
  isManagedUserAvatar: (userId: string, image: string) => Effect.Effect<boolean> = () =>
    Effect.succeed(false),
  options: { readonly production?: boolean } = {},
) {
  const database = createMigratedTestDatabase()
  const emails: AuthenticationEmail[] = []
  const deletionsStarted: string[] = []
  databases.push(database)
  const runPromise = yield* databaseRunner(database)
  const auth = createAuth({
    runPromise,
    database,
    baseURL: "http://localhost:3000",
    betterAuthInfra: { state: "disabled" },
    secret: "test-only-auth-secret-at-least-32-characters",
    trustedOrigins: ["http://localhost:3000"],
    turnstileSecret: options.production ? "1x0000000000000000000000000000000AA" : "unused",
    production: options.production ?? false,
    isManagedUserAvatar,
    initializeProfile: (user) => initializeUserProfile(user),
    beforeDeleteUser: (userId) =>
      Effect.sync(() => {
        deletionsStarted.push(userId)
      }),
    sendEmail: (email) =>
      Effect.sync(() => {
        emails.push(email)
      }),
  })
  return { auth, database, emails, deletionsStarted }
})

type TestAuth = Effect.Success<ReturnType<typeof setup>>

const signUpAndSignIn = Effect.fnUntraced(function* (
  { auth, database, emails }: TestAuth,
  account: { readonly email: string; readonly username?: string },
) {
  const signUp = yield* Effect.promise(() =>
    auth.handler(
      authRequest("/sign-up/email", {
        name: "Test User",
        ...(account.username === undefined ? {} : { username: account.username }),
        email: account.email,
        password: "correct-horse-battery-staple",
      }),
    ),
  )
  assert.ok(signUp.ok, `Sign-up failed with ${signUp.status.toString()}.`)
  database
    .update(schema.user)
    .set({ emailVerified: true })
    .where(eq(schema.user.email, account.email.toLowerCase()))
    .run()
  const signIn = yield* Effect.promise(() =>
    auth.handler(
      authRequest("/sign-in/email", {
        email: account.email,
        password: "correct-horse-battery-staple",
      }),
    ),
  )
  emails.length = 0
  return responseCookie(signIn)
})

function lastEmailCode(emails: readonly AuthenticationEmail[], to: string) {
  const content = emails.findLast((email) => email.to === to)?.content
  assert.ok(content?.template === "email-otp", `No email code was sent to ${to}.`)
  return content
}

const sessionBody = Effect.fnUntraced(function* (auth: TestAuth["auth"], cookie: string) {
  const response = yield* Effect.promise(() => auth.handler(sessionRequest(cookie)))
  const body: unknown = yield* readTestBody(() => response.json())
  return body
})

function authRequest(path: string, body: unknown, cookie?: string) {
  return new Request(`http://localhost:3000/api/auth${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost:3000",
      ...(cookie ? { cookie } : {}),
    },
    body: jsonText(body),
  })
}

function sessionRequest(cookie: string) {
  return new Request("http://localhost:3000/api/auth/get-session", {
    headers: { cookie, origin: "http://localhost:3000" },
  })
}

function responseCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ")
}

function stringProperty(value: unknown, property: string) {
  if (typeof value !== "object" || value === null) return undefined
  const result: unknown = Reflect.get(value, property)
  return typeof result === "string" ? result : undefined
}

describe("request-scoped Better Auth", () => {
  effectTest("enables database joins and registers the Better Auth infrastructure plugins", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      databases.push(database)
      const runPromise = yield* databaseRunner(database)
      const auth = createAuth({
        runPromise,
        database,
        baseURL: "http://localhost:3000",
        betterAuthInfra: { state: "enabled", apiKey: "test-only-better-auth-api-key" },
        secret: "test-only-auth-secret-at-least-32-characters",
        trustedOrigins: ["http://localhost:3000"],
        turnstileSecret: "not-used-in-this-test",
        production: false,
        isManagedUserAvatar: () => Effect.succeed(false),
        sendEmail: () => Effect.void,
      })

      expect(auth.options).toMatchObject({ advanced: { database: { joins: true } } })

      const pluginIds = auth.options.plugins.map((plugin) => plugin.id)
      expect(pluginIds).toContain("dash")
      expect(pluginIds).toContain("sentinel")
      expect(pluginIds).not.toContain("magic-link")
    }),
  )

  effectTest("leaves out Dash and Sentinel when the hosted Better Auth service is disabled", () =>
    Effect.gen(function* () {
      const { auth } = yield* setup()

      const pluginIds = auth.options.plugins.map((plugin) => plugin.id)
      expect(pluginIds).not.toContain("dash")
      expect(pluginIds).not.toContain("sentinel")
      // The activity endpoint does not exist, so it cannot fail upstream with a 500.
      const response = yield* Effect.promise(() =>
        auth.handler(new Request("http://localhost:3000/api/auth/events/audit-logs")),
      )
      expect(response.status).toBe(404)
    }),
  )

  effectTest("serves the Better Auth OpenAPI schema", () =>
    Effect.gen(function* () {
      const { auth } = yield* setup()

      const response = yield* Effect.promise(() =>
        auth.handler(new Request("http://localhost:3000/api/auth/open-api/generate-schema")),
      )

      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("application/json")
    }),
  )

  effectTest("hands Better Auth background work to the configured runtime handler", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      databases.push(database)
      const scheduled: Promise<unknown>[] = []
      const handler = (promise: Promise<unknown>) => {
        scheduled.push(promise)
      }
      const runPromise = yield* databaseRunner(database)
      const auth = createAuth({
        runPromise,
        database,
        baseURL: "http://localhost:3000",
        betterAuthInfra: { state: "disabled" },
        secret: "test-only-auth-secret-at-least-32-characters",
        trustedOrigins: ["http://localhost:3000"],
        turnstileSecret: "not-used-in-this-test",
        production: false,
        isManagedUserAvatar: () => Effect.succeed(false),
        sendEmail: () => Effect.void,
        backgroundTasks: { handler },
      })

      auth.options.advanced.backgroundTasks?.handler(Promise.resolve())
      expect(scheduled).toHaveLength(1)
    }),
  )

  effectTest("rejects sign-up passwords shorter than the form allows", () =>
    Effect.gen(function* () {
      const { auth, database } = yield* setup()

      const tooShort = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Short Password",
            email: "short@example.com",
            password: "elevenchars",
          }),
        ),
      )
      const longEnough = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Long Password",
            email: "long@example.com",
            password: "twelve-chars",
          }),
        ),
      )

      expect(tooShort.status).toBe(400)
      expect(longEnough.status).toBe(200)
      expect(database.select({ email: schema.user.email }).from(schema.user).all()).toEqual([
        { email: "long@example.com" },
      ])
    }),
  )

  effectTest("registers an unverified user and dispatches a verification code", () =>
    Effect.gen(function* () {
      const { auth, database, emails } = yield* setup()
      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Avery Wrench",
            username: "avery",
            email: "Avery@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )

      expect(response.status).toBe(200)
      expect(response.headers.get("set-cookie")).toBeNull()
      expect(database.select().from(schema.user).all()).toHaveLength(1)
      expect(database.select().from(schema.user).get()?.emailVerified).toBeFalse()
      expect(emails.map((email) => email.content.template)).toEqual(["email-otp"])
      expect(emails[0]?.content).toMatchObject({
        template: "email-otp",
        purpose: "email-verification",
        email: "avery@example.com",
        expirationMinutes: 5,
      })
    }),
  )

  effectTest("automatically signs in a user after email OTP verification", () =>
    Effect.gen(function* () {
      const { auth, database, emails } = yield* setup()
      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Verified User",
            username: "verified-user",
            email: "verified@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      const verificationEmail = emails[0]?.content
      assert.ok(
        verificationEmail?.template === "email-otp",
        "The verification email did not include an email OTP.",
      )

      const verificationResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/verify-email", {
            email: "verified@example.com",
            otp: verificationEmail.code,
          }),
        ),
      )
      const cookie = responseCookie(verificationResponse)

      expect(verificationResponse.status).toBe(200)
      expect(cookie).toContain("pistonpost.session_token=")
      expect(database.select().from(schema.user).get()?.emailVerified).toBeTrue()
      expect(database.select().from(schema.session).all()).toHaveLength(1)

      const sessionResponse = yield* Effect.promise(() => auth.handler(sessionRequest(cookie)))
      const actual = yield* readTestBody(() => sessionResponse.json<unknown>())
      expect(actual).toMatchObject({
        user: { email: "verified@example.com", emailVerified: true },
      })
    }),
  )

  effectTest("signs an existing user in with an emailed code", () =>
    Effect.gen(function* () {
      const { auth, database, emails } = yield* setup()
      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Email Code User",
            username: "email-code-user",
            email: "code@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      database
        .update(schema.user)
        .set({ emailVerified: true })
        .where(sql`true`)
        .run()
      emails.length = 0

      const sendResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/send-verification-otp", {
            email: "code@example.com",
            type: "sign-in",
          }),
        ),
      )
      const signInEmail = emails[0]?.content
      assert.ok(
        signInEmail?.template === "email-otp",
        "The email code sign-in did not dispatch an OTP.",
      )

      expect(sendResponse.status).toBe(200)
      expect(signInEmail.purpose).toBe("sign-in")

      const unknownResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/send-verification-otp", {
            email: "new-visitor@example.com",
            type: "sign-in",
          }),
        ),
      )
      expect(unknownResponse.status).toBe(sendResponse.status)
      const unknownBody = yield* readTestBody(() => unknownResponse.json<unknown>())
      const registeredBody = yield* readTestBody(() => sendResponse.json<unknown>())
      expect(unknownBody).toEqual(registeredBody)
      expect(emails).toHaveLength(1)

      const signInResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-in/email-otp", {
            email: "code@example.com",
            otp: signInEmail.code,
          }),
        ),
      )
      const cookie = responseCookie(signInResponse)

      expect(signInResponse.status).toBe(200)
      expect(cookie).toContain("pistonpost.session_token=")
      const session = yield* sessionBody(auth, cookie)
      expect(session).toMatchObject({
        user: { email: "code@example.com", emailVerified: true },
      })
    }),
  )

  effectTest("resets a password with an emailed code", () =>
    Effect.gen(function* () {
      const { auth, database, emails } = yield* setup()
      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Email OTP Recovery",
            username: "email-otp-recovery",
            email: "recovery@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      database
        .update(schema.user)
        .set({ emailVerified: true })
        .where(sql`true`)
        .run()
      emails.length = 0

      const requestResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/request-password-reset", {
            email: "recovery@example.com",
          }),
        ),
      )
      const passwordResetEmail = emails[0]?.content
      assert.ok(
        passwordResetEmail?.template === "email-otp",
        "Password recovery did not dispatch an email OTP.",
      )

      const resetResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/reset-password", {
            email: "recovery@example.com",
            otp: passwordResetEmail.code,
            password: "new-correct-horse-battery-staple",
          }),
        ),
      )
      const signInResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-in/email", {
            email: "recovery@example.com",
            password: "new-correct-horse-battery-staple",
          }),
        ),
      )

      expect(requestResponse.status).toBe(200)
      expect(passwordResetEmail.purpose).toBe("forget-password")
      expect(resetResponse.status).toBe(200)
      expect(responseCookie(signInResponse)).toContain("pistonpost.session_token=")
    }),
  )

  effectTest("completes a password sign-in with an emailed second factor", () =>
    Effect.gen(function* () {
      const { auth, database, emails } = yield* setup()
      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Two Factor User",
            username: "two-factor-user",
            email: "two-factor@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      database
        .update(schema.user)
        .set({ emailVerified: true })
        .where(sql`true`)
        .run()
      const initialSignIn = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-in/email", {
            email: "two-factor@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      const initialCookie = responseCookie(initialSignIn)

      const enableResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/two-factor/enable",
            { password: "correct-horse-battery-staple" },
            initialCookie,
          ),
        ),
      )
      const enableBody: unknown = yield* readTestBody(() => enableResponse.json())
      const totpUri = stringProperty(enableBody, "totpURI")
      assert.ok(totpUri, "Two-factor enrollment did not return a TOTP URI.")

      expect(enableResponse.status).toBe(200)
      expect(new URL(totpUri).protocol).toBe("otpauth:")
      expect(database.select().from(schema.twoFactor).get()?.verified).toBeFalse()

      database
        .update(schema.user)
        .set({ twoFactorEnabled: true })
        .where(sql`true`)
        .run()
      database
        .update(schema.twoFactor)
        .set({ verified: true })
        .where(sql`true`)
        .run()
      emails.length = 0

      const challengedSignIn = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-in/email", {
            email: "two-factor@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      const challengeBody: unknown = yield* readTestBody(() => challengedSignIn.clone().json())
      const challengeCookie = responseCookie(challengedSignIn)

      expect(challengeBody).toMatchObject({
        twoFactorRedirect: true,
        twoFactorMethods: ["totp", "otp"],
      })
      expect(challengeCookie).toContain("pistonpost.session_token=;")
      expect(challengeCookie).toContain("pistonpost.two_factor=")

      const sendOtpResponse = yield* Effect.promise(() =>
        auth.handler(authRequest("/two-factor/send-otp", { trustDevice: false }, challengeCookie)),
      )
      const secondFactorEmail = emails[0]?.content
      assert.ok(
        secondFactorEmail?.template === "two-factor-otp",
        "The two-factor challenge did not dispatch an email code.",
      )
      const verifyOtpResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/two-factor/verify-otp",
            { code: secondFactorEmail.code, trustDevice: false },
            challengeCookie,
          ),
        ),
      )
      const authenticatedCookie = responseCookie(verifyOtpResponse)

      expect(sendOtpResponse.status).toBe(200)
      expect(secondFactorEmail.expirationMinutes).toBe(3)
      expect(verifyOtpResponse.status).toBe(200)
      expect(authenticatedCookie).toContain("pistonpost.session_token=")
    }),
  )

  effectTest("does not share database state between auth factories", () =>
    Effect.gen(function* () {
      const first = yield* setup()
      const second = yield* setup()
      const response = yield* Effect.promise(() =>
        first.auth.handler(
          authRequest("/sign-up/email", {
            name: "First User",
            username: "first-user",
            email: "first@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )

      expect(response.status).toBe(200)
      expect(first.database.select().from(schema.user).all()).toHaveLength(1)
      expect(second.database.select().from(schema.user).all()).toHaveLength(0)
    }),
  )

  effectTest("rejects captcha-protected requests without a Turnstile token", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      databases.push(database)
      const runPromise = yield* databaseRunner(database)
      const auth = createAuth({
        runPromise,
        database,
        baseURL: "http://localhost:3000",
        betterAuthInfra: { state: "disabled" },
        secret: "test-only-auth-secret-at-least-32-characters",
        trustedOrigins: ["http://localhost:3000"],
        turnstileSecret: "1x0000000000000000000000000000000AA",
        production: true,
        isManagedUserAvatar: () => Effect.succeed(false),
        sendEmail: () => Effect.void,
      })

      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Missing Captcha",
            username: "missing-captcha",
            email: "captcha@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )

      expect(response.status).toBe(400)
      expect(database.select().from(schema.user).all()).toHaveLength(0)
    }),
  )

  effectTest("changes the email with codes sent to the current and the new address", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database, emails } = context
      const cookie = yield* signUpAndSignIn(context, {
        email: "current@example.com",
        username: "email-change-tester",
      })

      // The settings card asks for a "change-email" code for the current address.
      const currentCodeResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/email-otp/send-verification-otp",
            { email: "current@example.com", type: "change-email" },
            cookie,
          ),
        ),
      )
      expect(currentCodeResponse.status).toBe(200)
      const currentCode = lastEmailCode(emails, "current@example.com")

      const requestResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/email-otp/request-email-change",
            { newEmail: "next@example.com", otp: currentCode.code },
            cookie,
          ),
        ),
      )
      expect(requestResponse.status).toBe(200)
      const newCode = lastEmailCode(emails, "next@example.com")
      expect(newCode.purpose).toBe("change-email")

      const changeResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/email-otp/change-email",
            { newEmail: "next@example.com", otp: newCode.code },
            cookie,
          ),
        ),
      )
      expect(changeResponse.status).toBe(200)
      expect(database.select().from(schema.user).get()).toMatchObject({
        email: "next@example.com",
        emailVerified: true,
      })
      const actual3 = yield* sessionBody(auth, cookie)
      expect(actual3).toMatchObject({
        user: { email: "next@example.com" },
      })
    }),
  )

  effectTest("requires the current address code before it sends a code to the new address", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database, emails } = context
      const cookie = yield* signUpAndSignIn(context, { email: "owner@example.com" })

      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/request-email-change", { newEmail: "thief@example.com" }, cookie),
        ),
      )

      expect(response.status).toBe(400)
      expect(emails).toHaveLength(0)
      expect(database.select().from(schema.user).get()?.email).toBe("owner@example.com")
    }),
  )

  effectTest("does not send a change-email code for another account's address", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, emails } = context
      yield* signUpAndSignIn(context, { email: "victim@example.com" })
      const cookie = yield* signUpAndSignIn(context, { email: "attacker@example.com" })

      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/email-otp/send-verification-otp",
            { email: "victim@example.com", type: "change-email" },
            cookie,
          ),
        ),
      )

      expect(response.status).toBe(400)
      expect(emails).toHaveLength(0)
    }),
  )

  effectTest("routes account deletion confirmation through the authenticated redirect view", () =>
    Effect.gen(function* () {
      const { auth, database, emails, deletionsStarted } = yield* setup()
      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Account Deletion Tester",
            username: "account-deletion-tester",
            email: "delete@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      database
        .update(schema.user)
        .set({ emailVerified: true })
        .where(sql`true`)
        .run()

      const signInResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-in/email", {
            email: "delete@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      const cookie = signInResponse.headers
        .getSetCookie()
        .map((value) => value.split(";", 1)[0])
        .join("; ")
      emails.length = 0

      const response = yield* Effect.promise(() =>
        auth.handler(authRequest("/delete-user", { callbackURL: "/" }, cookie)),
      )

      expect(response.status).toBe(200)
      expect(emails).toHaveLength(1)
      expect(emails[0]?.content.template).toBe("account-deletion")

      const deletionEmail = emails[0]?.content
      assert.ok(
        deletionEmail?.template === "account-deletion",
        "The account deletion email did not include a confirmation link.",
      )

      const authenticatedRedirect = new URL(deletionEmail.url)
      expect(authenticatedRedirect.pathname).toBe("/auth/redirect")

      const callbackPath = authenticatedRedirect.searchParams.get("redirectTo")
      assert.ok(callbackPath, "The authenticated redirect did not include its callback.")
      expect(callbackPath).toStartWith("/api/auth/delete-user/callback?")

      const deletionResponse = yield* Effect.promise(() =>
        auth.handler(
          new Request(new URL(callbackPath, "http://localhost:3000"), {
            headers: { cookie, origin: "http://localhost:3000" },
          }),
        ),
      )

      expect(deletionResponse.status).toBe(302)
      expect(deletionResponse.headers.get("location")).toBe("/")
      expect(database.select().from(schema.user).all()).toHaveLength(0)
      expect(deletionsStarted).toHaveLength(1)
    }),
  )

  effectTest("starts the account purge when an admin removes a user", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database, deletionsStarted } = context
      const adminCookie = yield* signUpAndSignIn(context, { email: "admin@example.com" })
      yield* signUpAndSignIn(context, { email: "removed@example.com" })
      database
        .update(schema.user)
        .set({ role: "admin" })
        .where(eq(schema.user.email, "admin@example.com"))
        .run()
      const removed = database
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(eq(schema.user.email, "removed@example.com"))
        .get()
      assert.ok(removed, "The removed user was not created.")

      const response = yield* Effect.promise(() =>
        auth.handler(authRequest("/admin/remove-user", { userId: removed.id }, adminCookie)),
      )

      expect(response.status).toBe(200)
      expect(database.select({ id: schema.user.id }).from(schema.user).all()).not.toContainEqual({
        id: removed.id,
      })
      expect(deletionsStarted).toEqual([removed.id])
    }),
  )

  effectTest("rejects external profile images and accepts the user's managed avatar", () =>
    Effect.gen(function* () {
      const mediaId = yield* randomUuid
      const managedImage = `/media/image/${mediaId}/avatar`
      const { auth, database } = yield* setup((_userId, image) =>
        Effect.succeed(image === managedImage),
      )
      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Avatar Tester",
            username: "avatar-tester",
            email: "avatar@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      database
        .update(schema.user)
        .set({ emailVerified: true })
        .where(sql`true`)
        .run()

      const signInResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-in/email", {
            email: "avatar@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )
      expect(signInResponse.status).toBe(200)
      const cookie = signInResponse.headers
        .getSetCookie()
        .map((value) => value.split(";", 1)[0])
        .join("; ")
      expect(cookie).toContain("pistonpost.session_token=")

      const rejected = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/update-user", { image: "https://tracker.example/pixel.png" }, cookie),
        ),
      )
      expect(rejected.status).toBe(400)
      expect(database.select().from(schema.user).get()?.image).toBeNull()

      const accepted = yield* Effect.promise(() =>
        auth.handler(authRequest("/update-user", { image: managedImage }, cookie)),
      )
      expect(accepted.status).toBe(200)
      expect(database.select().from(schema.user).get()?.image).toBe(managedImage)
    }),
  )

  effectTest("asks a two-factor user for the second factor after an email code sign-in", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database, emails } = context
      yield* signUpAndSignIn(context, { email: "guarded@example.com" })
      database
        .delete(schema.session)
        .where(sql`true`)
        .run()
      database
        .update(schema.user)
        .set({ twoFactorEnabled: true })
        .where(sql`true`)
        .run()

      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/send-verification-otp", {
            email: "guarded@example.com",
            type: "sign-in",
          }),
        ),
      )
      const signInCode = lastEmailCode(emails, "guarded@example.com")
      const signInResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-in/email-otp", { email: "guarded@example.com", otp: signInCode.code }),
        ),
      )
      const challengeCookie = responseCookie(signInResponse)

      const actual4 = yield* readTestBody(() => signInResponse.clone().json<unknown>())
      expect(actual4).toMatchObject({
        twoFactorRedirect: true,
        twoFactorMethods: ["otp"],
      })
      expect(challengeCookie).toContain("pistonpost.session_token=;")
      expect(challengeCookie).toContain("pistonpost.two_factor=")
      expect(database.select().from(schema.session).all()).toHaveLength(0)
      const actual5 = yield* sessionBody(auth, challengeCookie)
      expect(actual5).toBeNull()

      emails.length = 0
      yield* Effect.promise(() =>
        auth.handler(authRequest("/two-factor/send-otp", { trustDevice: false }, challengeCookie)),
      )
      const secondFactor = emails[0]?.content
      assert.ok(
        secondFactor?.template === "two-factor-otp",
        "The two-factor challenge did not dispatch an email code.",
      )
      const verifyResponse = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/two-factor/verify-otp",
            { code: secondFactor.code, trustDevice: false },
            challengeCookie,
          ),
        ),
      )
      expect(verifyResponse.status).toBe(200)
      const actual6 = yield* sessionBody(auth, responseCookie(verifyResponse))
      expect(actual6).toMatchObject({
        user: { email: "guarded@example.com" },
      })
    }),
  )

  effectTest("does not sign a two-factor user in through email verification codes", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database, emails } = context
      yield* signUpAndSignIn(context, { email: "verified-guard@example.com" })
      database
        .delete(schema.session)
        .where(sql`true`)
        .run()
      database
        .update(schema.user)
        .set({ twoFactorEnabled: true })
        .where(sql`true`)
        .run()

      yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/send-verification-otp", {
            email: "verified-guard@example.com",
            type: "email-verification",
          }),
        ),
      )
      const code = lastEmailCode(emails, "verified-guard@example.com")
      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/verify-email", {
            email: "verified-guard@example.com",
            otp: code.code,
          }),
        ),
      )

      const actual7 = yield* readTestBody(() => response.clone().json<unknown>())
      expect(actual7).toMatchObject({
        twoFactorRedirect: true,
      })
      expect(database.select().from(schema.session).all()).toHaveLength(0)
    }),
  )

  effectTest("applies revoked sessions, bans, and role changes on the next session read", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database } = context
      const cookie = yield* signUpAndSignIn(context, { email: "fresh@example.com" })
      const headers = new Headers({ cookie })

      const actual8 = yield* Effect.promise(() => auth.api.getSession({ headers }))
      expect(actual8).toMatchObject({
        user: { role: "user" },
      })

      database
        .update(schema.user)
        .set({ role: "admin" })
        .where(sql`true`)
        .run()
      const actual9 = yield* Effect.promise(() => auth.api.getSession({ headers }))
      expect(actual9).toMatchObject({
        user: { role: "admin" },
      })

      database
        .update(schema.user)
        .set({ banned: true })
        .where(sql`true`)
        .run()
      const actual10 = yield* Effect.promise(() => auth.api.getSession({ headers }))
      expect(actual10).toMatchObject({
        user: { banned: true },
      })

      database
        .delete(schema.session)
        .where(sql`true`)
        .run()
      const actual11 = yield* Effect.promise(() => auth.api.getSession({ headers }))
      expect(actual11).toBeNull()
      const actual12 = yield* sessionBody(auth, cookie)
      expect(actual12).toBeNull()
    }),
  )

  effectTest("keeps the profile username in step with Better Auth username changes", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database } = context
      const cookie = yield* signUpAndSignIn(context, {
        email: "rename@example.com",
        username: "Old",
      })
      const userId = database.select().from(schema.user).get()?.id
      assert.ok(userId, "The user was not created.")

      expect(
        database.select().from(schema.profiles).where(eq(schema.profiles.userId, userId)).get(),
      ).toMatchObject({ username: "Old", normalizedUsername: "old" })

      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/update-user", { username: "NewName", displayUsername: "NewName" }, cookie),
        ),
      )

      expect(response.status).toBe(200)
      expect(database.select().from(schema.user).get()).toMatchObject({
        username: "newname",
        displayUsername: "NewName",
      })
      expect(
        database.select().from(schema.profiles).where(eq(schema.profiles.userId, userId)).get(),
      ).toMatchObject({ username: "NewName", normalizedUsername: "newname" })
    }),
  )

  effectTest("rejects a username change that collides with another profile", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database } = context
      yield* signUpAndSignIn(context, { email: "first@example.com", username: "taken" })
      // A profile can own a name that no Better Auth user row carries.
      database
        .update(schema.user)
        .set({ username: "renamed", displayUsername: "renamed" })
        .where(eq(schema.user.email, "first@example.com"))
        .run()
      const cookie = yield* signUpAndSignIn(context, {
        email: "second@example.com",
        username: "other",
      })

      const response = yield* Effect.promise(() =>
        auth.handler(authRequest("/update-user", { username: "Taken" }, cookie)),
      )

      expect(response.status).toBe(400)
      expect(
        database
          .select({ username: schema.user.username })
          .from(schema.user)
          .where(eq(schema.user.email, "second@example.com"))
          .get(),
      ).toEqual({ username: "other" })
      expect(
        database
          .select({ username: schema.profiles.normalizedUsername })
          .from(schema.profiles)
          .all()
          .map(({ username }) => username)
          .toSorted(),
      ).toEqual(["other", "taken"])
    }),
  )

  effectTest("grants the same admin permissions on the client as on the server", () =>
    Effect.gen(function* () {
      const { auth, database } = yield* setup()
      const authClient = createPistonPostAuthClient("http://localhost:3000")
      const permissions: AdminRolePermissions[] = [
        { user: ["list"] },
        { user: ["set-role"] },
        { user: ["impersonate-admins"] },
        { session: ["revoke"] },
        { user: ["get", "update"] },
      ]
      const roles = ["admin", "user", "user,admin", "moderator", null]
      const now = yield* currentDate
      database
        .insert(schema.user)
        .values(
          roles.map((role, index) => ({
            id: `role-user-${index.toString()}`,
            name: "Role user",
            email: `role-${index.toString()}@example.com`,
            role,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .run()

      for (const [index, role] of roles.entries()) {
        for (const permission of permissions) {
          // The server reads the stored role, which may hold several roles or none.
          const server = yield* Effect.promise(() =>
            auth.api.userHasPermission({
              body: { userId: `role-user-${index.toString()}`, permissions: permission },
            }),
          )
          const allowed = hasAdminRolePermission(authClient, role, permission)
          expect({ role, permission, allowed }).toEqual({
            role,
            permission,
            allowed: server.success,
          })
        }
      }
    }),
  )

  effectTest("lets an admin save a user who keeps their own username", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database } = context
      const adminCookie = yield* signUpAndSignIn(context, {
        email: "editor@example.com",
        username: "editor",
      })
      yield* signUpAndSignIn(context, { email: "member@example.com", username: "Member" })
      yield* signUpAndSignIn(context, { email: "neighbor@example.com", username: "neighbor" })
      database
        .update(schema.user)
        .set({ role: "admin" })
        .where(eq(schema.user.email, "editor@example.com"))
        .run()
      const member = () =>
        database
          .select({
            id: schema.user.id,
            name: schema.user.name,
            username: schema.user.username,
            displayUsername: schema.user.displayUsername,
          })
          .from(schema.user)
          .where(eq(schema.user.email, "member@example.com"))
          .get()
      const memberId = member()?.id
      assert.ok(memberId, "The member was not created.")

      const saved = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/admin/update-user",
            {
              userId: memberId,
              data: { name: "Renamed Member", username: "Member", displayUsername: "Member" },
            },
            adminCookie,
          ),
        ),
      )

      expect(saved.status).toBe(200)
      expect(member()).toMatchObject({
        name: "Renamed Member",
        username: "member",
        displayUsername: "Member",
      })

      const taken = yield* Effect.promise(() =>
        auth.handler(
          authRequest(
            "/admin/update-user",
            { userId: memberId, data: { username: "neighbor", displayUsername: "neighbor" } },
            adminCookie,
          ),
        ),
      )

      const takenBody: unknown = yield* readTestBody(() => taken.json())
      expect(taken.status).toBe(400)
      expect(takenBody).toMatchObject({ code: "USERNAME_IS_ALREADY_TAKEN" })
      expect(member()).toMatchObject({ username: "member", displayUsername: "Member" })
    }),
  )

  effectTest("rejects a sign-up whose username another profile owns", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { auth, database } = context
      yield* signUpAndSignIn(context, { email: "owner@example.com", username: "claimed" })
      database
        .update(schema.user)
        .set({ username: null, displayUsername: null })
        .where(eq(schema.user.email, "owner@example.com"))
        .run()

      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/sign-up/email", {
            name: "Late User",
            username: "Claimed",
            email: "late@example.com",
            password: "correct-horse-battery-staple",
          }),
        ),
      )

      expect(response.status).toBe(400)
      expect(database.select().from(schema.user).all()).toHaveLength(1)
    }),
  )

  effectTest("gives every new account a valid, unique profile username", () =>
    Effect.gen(function* () {
      const context = yield* setup()
      const { database } = context
      yield* signUpAndSignIn(context, { email: "Same.Name+tag@example.com" })
      yield* signUpAndSignIn(context, { email: "same.name+tag@example.org" })
      yield* signUpAndSignIn(context, { email: "+@example.net" })

      const usernames = database
        .select({
          username: schema.profiles.username,
          normalized: schema.profiles.normalizedUsername,
        })
        .from(schema.profiles)
        .all()

      expect(database.select().from(schema.user).all()).toHaveLength(3)
      expect(usernames).toHaveLength(3)
      expect(new Set(usernames.map(({ normalized }) => normalized)).size).toBe(3)
      expect(usernames.map(({ username }) => username)).toContain("same.name-tag")
      expect(usernames.some(({ username }) => /^same\.name-tag-[0-9a-f]{6}$/u.test(username))).toBe(
        true,
      )
      expect(usernames.map(({ username }) => username)).toContain("user")
      for (const { username } of usernames) expect(isValidUsername(username)).toBe(true)
    }),
  )

  effectTest("requires a captcha on every sign-in, sign-up, and recovery entry point", () =>
    Effect.gen(function* () {
      const { auth, database, emails } = yield* setup(() => Effect.succeed(false), {
        production: true,
      })
      const protectedRequests = [
        ["/sign-up/email", { name: "Bot", email: "bot@example.com", password: "long-password-1" }],
        ["/sign-in/email", { email: "bot@example.com", password: "long-password-1" }],
        ["/sign-in/username", { username: "bot", password: "long-password-1" }],
        ["/request-password-reset", { email: "bot@example.com" }],
        ["/email-otp/send-verification-otp", { email: "bot@example.com", type: "sign-in" }],
        ["/email-otp/send-verification-otp", { email: "bot@example.com", type: "forget-password" }],
        ["/email-otp/request-password-reset", { email: "bot@example.com" }],
        ["/forget-password/email-otp", { email: "bot@example.com" }],
      ] as const

      const responses = yield* Effect.forEach(
        protectedRequests,
        ([path, body]) =>
          Effect.gen(function* () {
            const response = yield* Effect.promise(() => auth.handler(authRequest(path, body)))
            const responseBody: unknown = yield* readTestBody(() => response.json())
            return { path, status: response.status, body: responseBody }
          }),
        { concurrency: "unbounded" },
      )
      for (const response of responses) {
        expect(response).toMatchObject({ status: 400, body: { code: "MISSING_RESPONSE" } })
      }
      expect(database.select().from(schema.user).all()).toHaveLength(0)
      expect(emails).toHaveLength(0)
    }),
  )

  effectTest("lets verification codes through without a captcha", () =>
    Effect.gen(function* () {
      const { auth } = yield* setup(() => Effect.succeed(false), { production: true })

      const response = yield* Effect.promise(() =>
        auth.handler(
          authRequest("/email-otp/send-verification-otp", {
            email: "nobody@example.com",
            type: "email-verification",
          }),
        ),
      )

      expect(response.status).toBe(200)
    }),
  )
})
