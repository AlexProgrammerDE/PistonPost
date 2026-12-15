import { dash, sentinel } from "@better-auth/infra"
import { passkey } from "@better-auth/passkey"
import type { BetterAuthPlugin } from "better-auth"
import { emailHarmony } from "better-auth-harmony"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api"
import { betterAuth, type BetterAuthOptions } from "better-auth/minimal"
import {
  admin,
  bearer,
  captcha,
  emailOTP,
  haveIBeenPwned,
  lastLoginMethod,
  multiSession,
  oauthPopup,
  openAPI,
  twoFactor,
  username,
} from "better-auth/plugins"
import { tanstackStartCookies } from "better-auth/tanstack-start"
import { type Cause, Effect, Option, Predicate, Schema } from "effect"

import type { D1DatabaseClient } from "@/db/d1-database"
import type { SqliteDatabaseClient } from "@/db/database"
import type { Database } from "@/db/database-service"
import * as schema from "@/db/schema"
import { isValidUsername, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/domain/validation"
import type { EmailContent } from "@/email/email"
import { authenticationMessage } from "@/email/messages"
import { OperationError } from "@/server/operation"

import { createAuthRedirectUrl } from "./auth-redirect"
import { findUsernameOwner, syncProfileUsername } from "./profile"

export type AuthenticationEmail = {
  readonly to: string
  readonly content: EmailContent
  readonly idempotencyKey: string
}

/**
 * A failed callback rejects the Better Auth hook that called it with the same error. Callbacks run
 * on the `Database` session that `runPromise` provides.
 */
type AuthCallback<A = void> = Effect.Effect<A, Cause.YieldableError, Database>

export type AuthRuntime = {
  /**
   * Runs one hook program where Better Auth expects a Promise. The caller supplies it, so hooks
   * keep the caller's Effect context and each hook runs its program once.
   */
  readonly runPromise: <A, E>(program: Effect.Effect<A, E, Database>) => Promise<A>
  /** Better Auth's own adapter. Hook programs use the `Database` service. */
  readonly database: D1DatabaseClient | SqliteDatabaseClient
  readonly baseURL: string
  /** Dash and Sentinel need the hosted Better Auth service and its API key. */
  readonly betterAuthInfra:
    | { readonly state: "enabled"; readonly apiKey: string }
    | { readonly state: "disabled" }
  readonly secret: string
  readonly trustedOrigins: readonly string[]
  readonly turnstileSecret: string
  readonly production: boolean
  readonly sendEmail: (message: AuthenticationEmail) => AuthCallback
  readonly backgroundTasks?: {
    readonly handler: (promise: Promise<unknown>) => void
  }
  readonly isManagedUserAvatar: (userId: string, image: string) => AuthCallback<boolean>
  readonly beforeDeleteUser?: (userId: string) => AuthCallback
  readonly afterDeleteUser?: (userId: string) => AuthCallback
  readonly notifyNewDevice?: (userId: string, sessionId: string) => AuthCallback
  readonly queueSecurityNotification?: (
    userId: string,
    action: "auth.password-reset" | "auth.new-device",
    entityId: string,
  ) => AuthCallback
  readonly initializeProfile?: (user: {
    readonly id: string
    readonly email: string
    readonly name: string
    readonly username?: string | null
    readonly displayUsername?: string | null
  }) => AuthCallback
}

/** Paths that rely on Better Auth defaults or plugin options outside this list stay unprotected. */
const CAPTCHA_ENDPOINTS = [
  "/sign-up/email",
  "/sign-in/email",
  "/sign-in/username",
  "/request-password-reset",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
]
const SEND_EMAIL_CODE_PATH = "/email-otp/send-verification-otp"
const ADMIN_UPDATE_USER_PATH = "/admin/update-user"

/**
 * Sign-in paths that create a session from something other than the password.
 * Better Auth's two-factor hook only covers password and phone sign-in.
 */
const CODE_SIGN_IN_PATHS = new Set(["/sign-in/email-otp", "/email-otp/verify-email"])

function rejectUnmanagedAvatar() {
  return Effect.fail(
    APIError.fromStatus("BAD_REQUEST", {
      message: "Profile images must be uploaded through PistonPost.",
    }),
  )
}

function rejectTakenUsername() {
  return Effect.fail(
    APIError.fromStatus("BAD_REQUEST", {
      code: "USERNAME_IS_ALREADY_TAKEN",
      message: "Username is already taken. Please try another.",
    }),
  )
}

function rejectInvalidDisplayUsername() {
  return Effect.fail(
    APIError.fromStatus("BAD_REQUEST", {
      code: "INVALID_DISPLAY_USERNAME",
      message: "Display username is invalid",
    }),
  )
}

/**
 * The username plugin checks a username on `/admin/update-user` against the admin's own user id, so
 * it rejects the target user's unchanged username as taken. Drop an unchanged username before the
 * plugin sees it. A changed username still goes through the plugin's checks and the owner check in
 * the user update hook. The plugin skips its display username check without a username, so run it
 * here.
 */
const dropUnchangedAdminUsername = Effect.fn("Auth.dropUnchangedAdminUsername")(function* (
  body: unknown,
  findUserById: (userId: string) => Promise<object | null>,
) {
  if (!Predicate.isObject(body)) return undefined
  const userId = body["userId"]
  const data = body["data"]
  if (typeof userId !== "string" || !Predicate.isObject(data)) return undefined
  const requestedUsername = data["username"]
  if (typeof requestedUsername !== "string") return undefined

  const target = yield* Effect.promise(() => findUserById(userId))
  // The plugin stores usernames lowercased.
  if (!target || Reflect.get(target, "username") !== requestedUsername.toLowerCase()) {
    return undefined
  }

  Reflect.deleteProperty(data, "username")
  const displayUsername = data["displayUsername"]
  if (typeof displayUsername === "string" && !isValidUsername(displayUsername)) {
    return yield* rejectInvalidDisplayUsername()
  }
  return undefined
})

/**
 * Reuse the two-factor plugin's sign-in challenge for email-code sign-in, so a
 * code sent to the inbox never replaces the second factor.
 */
function challengeCodeSignIn(plugin: ReturnType<typeof twoFactor>): ReturnType<typeof twoFactor> {
  return {
    ...plugin,
    hooks: {
      ...plugin.hooks,
      after: plugin.hooks.after.map((hook) => ({
        ...hook,
        matcher: (context) => hook.matcher(context) || CODE_SIGN_IN_PATHS.has(context.path ?? ""),
      })),
    },
  }
}

const decodeEmailCodeType = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String })),
)

const sendsEmailCodeToNewAddress = Effect.fn("Auth.sendsEmailCodeToNewAddress")(function* (
  request: Request,
) {
  if (request.method !== "POST" || !new URL(request.url).pathname.endsWith(SEND_EMAIL_CODE_PATH)) {
    return false
  }
  // An unreadable or malformed body has no code type, so it still needs a captcha.
  const body = yield* Effect.tryPromise({
    try: () => request.clone().text(),
    catch: (cause) => OperationError.make({ operation: "auth.email-code-body", cause }),
  }).pipe(
    Effect.map(decodeEmailCodeType),
    Effect.orElseSucceed(() => Option.none()),
  )
  const type = Option.map(body, (value) => value.type).pipe(Option.getOrUndefined)
  // Verification and change-email codes come from screens that render no
  // captcha. They only reach an address that already belongs to an account.
  return type !== "email-verification" && type !== "change-email"
})

/** Require a captcha for sign-in and password reset codes, but not for verification codes. */
function emailCodeCaptcha(runtime: AuthRuntime, verifier: ReturnType<typeof captcha>) {
  return {
    id: "email-code-captcha",
    onRequest: (request, context) =>
      runtime.runPromise(
        Effect.gen(function* () {
          if (!(yield* sendsEmailCodeToNewAddress(request))) return undefined
          return yield* Effect.promise(() => verifier.onRequest(request, context))
        }),
      ),
  } satisfies BetterAuthPlugin
}

export function createAuth(runtime: AuthRuntime) {
  const run = runtime.runPromise
  const send = (message: AuthenticationEmail) => run(runtime.sendEmail(message))

  return betterAuth({
    appName: "PistonPost",
    baseURL: runtime.baseURL,
    basePath: "/api/auth",
    secret: runtime.secret,
    database: drizzleAdapter(runtime.database, { provider: "sqlite", schema }),
    verification: {
      storeIdentifier: "hashed",
    },
    trustedOrigins: [...runtime.trustedOrigins],
    emailAndPassword: {
      enabled: true,
      // Match the sign-up form so direct API calls cannot set a shorter password.
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, url, token }) =>
        send({
          to: user.email,
          content: authenticationMessage({
            template: "password-reset",
            email: user.email,
            url,
            expirationMinutes: 60,
          }),
          idempotencyKey: `password-reset:${token}`,
        }),
      onPasswordReset: ({ user }) =>
        run(
          runtime.queueSecurityNotification?.(user.id, "auth.password-reset", user.id) ??
            Effect.void,
        ),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
    },
    user: {
      deleteUser: {
        enabled: true,
        sendDeleteAccountVerification: ({ user, url, token }) =>
          run(
            createAuthRedirectUrl(runtime.baseURL, url).pipe(
              Effect.flatMap((redirectUrl) =>
                runtime.sendEmail({
                  to: user.email,
                  content: authenticationMessage({
                    template: "account-deletion",
                    email: user.email,
                    url: redirectUrl,
                    expirationHours: 24,
                  }),
                  idempotencyKey: `account-deletion:${token}`,
                }),
              ),
            ),
          ),
        afterDelete: (user) => run(runtime.afterDeleteUser?.(user.id) ?? Effect.void),
      },
    },
    // No cookie cache: bans, revoked sessions, password resets, and role
    // changes must apply on the next request instead of after the cache expires.
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
    },
    advanced: {
      cookiePrefix: "pistonpost",
      database: {
        generateId: "uuid",
        joins: true,
      },
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
      },
      backgroundTasks: runtime.backgroundTasks,
    },
    hooks: {
      before: createAuthMiddleware((context) =>
        run(
          Effect.gen(function* () {
            const body: unknown = context.body
            if (context.path === ADMIN_UPDATE_USER_PATH) {
              yield* dropUnchangedAdminUsername(body, (userId) =>
                context.context.internalAdapter.findUserById(userId),
              )
              return
            }
            // The Better Auth UI change-email card asks for a "change-email" code
            // for the current address, but Better Auth checks the current address
            // against an "email-verification" code. Translate that one request.
            if (
              context.path !== SEND_EMAIL_CODE_PATH ||
              !Predicate.isObject(body) ||
              body["type"] !== "change-email"
            ) {
              return
            }
            const session = yield* Effect.promise(() => getSessionFromCtx(context))
            const email = body["email"]
            if (
              session &&
              typeof email === "string" &&
              email.toLowerCase() === session.user.email.toLowerCase()
            ) {
              body["type"] = "email-verification"
            }
          }),
        ),
      ),
    },
    databaseHooks: {
      user: {
        create: {
          before: (user) =>
            run(
              Effect.gen(function* () {
                if (user.image !== undefined && user.image !== null) {
                  return yield* rejectUnmanagedAvatar()
                }
                const requestedUsername = user["username"]
                const owner =
                  typeof requestedUsername === "string"
                    ? yield* findUsernameOwner(requestedUsername)
                    : undefined
                if (owner !== undefined) return yield* rejectTakenUsername()
                return undefined
              }),
            ),
          after: (user) => run(runtime.initializeProfile?.(user) ?? Effect.void),
        },
        // Self-service deletion and admin removal both delete the row here. Only the former runs
        // `deleteUser.beforeDelete`, so the account purge starts from the database hook.
        delete: {
          before: (user) => run(runtime.beforeDeleteUser?.(user.id) ?? Effect.void),
        },
        update: {
          before: (user, context) =>
            run(
              Effect.gen(function* () {
                const requestedUsername = user["username"]
                if (typeof requestedUsername === "string") {
                  const targetUserId: unknown =
                    context?.path === "/admin/update-user"
                      ? Reflect.get(new Object(context.body), "userId")
                      : context?.context.session?.user.id
                  const owner = yield* findUsernameOwner(requestedUsername)
                  if (owner !== undefined && owner !== targetUserId) {
                    return yield* rejectTakenUsername()
                  }
                }

                const image = user.image
                if (image === undefined || image === null) return undefined

                const userId = context?.context.session?.user.id
                if (
                  !userId ||
                  typeof image !== "string" ||
                  !(yield* runtime.isManagedUserAvatar(userId, image))
                ) {
                  return yield* rejectUnmanagedAvatar()
                }
                return undefined
              }),
            ),
          after: (user) => {
            const updatedUsername = user["username"]
            if (typeof updatedUsername !== "string") return Promise.resolve()
            return run(
              syncProfileUsername({
                id: user.id,
                username: updatedUsername,
                displayUsername:
                  typeof user["displayUsername"] === "string" ? user["displayUsername"] : null,
              }),
            )
          },
        },
      },
      session: {
        create: {
          after: (session) =>
            run(runtime.notifyNewDevice?.(session.userId, session.id) ?? Effect.void),
        },
      },
    },
    plugins: [
      bearer(),
      oauthPopup(),
      username({
        minUsernameLength: 1,
        maxUsernameLength: 32,
        usernameValidator: isValidUsername,
        displayUsernameValidator: isValidUsername,
      }),
      emailOTP({
        disableSignUp: true,
        expiresIn: 60 * 5,
        storeOTP: "hashed",
        allowedAttempts: 3,
        overrideDefaultEmailVerification: true,
        changeEmail: { enabled: true, verifyCurrentEmail: true },
        sendVerificationOTP: ({ email, otp, type }) =>
          send({
            to: email,
            content: authenticationMessage({
              template: "email-otp",
              purpose: type,
              email,
              code: otp,
              expirationMinutes: 5,
            }),
            idempotencyKey: `email-otp:${email}:${otp}`,
          }),
      }),
      challengeCodeSignIn(
        twoFactor({
          issuer: "PistonPost",
          otpOptions: {
            period: 3,
            allowedAttempts: 5,
            storeOTP: "hashed",
            sendOTP: ({ user, otp }) =>
              send({
                to: user.email,
                content: authenticationMessage({
                  template: "two-factor-otp",
                  purpose: "two-factor",
                  email: user.email,
                  code: otp,
                  expirationMinutes: 3,
                }),
                idempotencyKey: `two-factor:${user.id}:${otp}`,
              }),
          },
        }),
      ),
      passkey({ rpID: new URL(runtime.baseURL).hostname, rpName: "PistonPost" }),
      admin(),
      multiSession({ maximumSessions: 10 }),
      lastLoginMethod({
        storeInDatabase: true,
      }),
      haveIBeenPwned({ enabled: runtime.production }),
      emailHarmony(),
      ...(runtime.betterAuthInfra.state === "enabled"
        ? [
            dash({
              apiKey: runtime.betterAuthInfra.apiKey,
              activityTracking: { enabled: true },
            }),
            sentinel({ apiKey: runtime.betterAuthInfra.apiKey }),
          ]
        : []),
      openAPI(),
      ...(runtime.production
        ? [
            captcha({
              provider: "cloudflare-turnstile",
              secretKey: runtime.turnstileSecret,
              endpoints: CAPTCHA_ENDPOINTS,
            }),
            emailCodeCaptcha(
              runtime,
              captcha({
                provider: "cloudflare-turnstile",
                secretKey: runtime.turnstileSecret,
                endpoints: [SEND_EMAIL_CODE_PATH],
              }),
            ),
          ]
        : []),
      tanstackStartCookies(),
    ],
  } satisfies BetterAuthOptions)
}
