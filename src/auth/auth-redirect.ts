import { getSafeRedirectTo, viewPaths } from "@better-auth-ui/core"
import { Effect, Schema } from "effect"

const AUTH_BASE_PATH = "/auth"

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
export class AuthRedirectError extends Schema.TaggedError<
  AuthRedirectError,
  { readonly brand: unique symbol }
>()("AuthRedirectError", {}) {
  override get message() {
    return "Better Auth callback URLs must use the application origin."
  }
}

/**
 * Wrap a same-origin Better Auth callback in BAUI's authenticated redirect view.
 */
export function createAuthRedirectUrl(
  baseURL: string,
  callbackURL: string,
): Effect.Effect<string, AuthRedirectError> {
  const base = new URL(baseURL)
  const callback = new URL(callbackURL, base)
  const redirectTo = getSafeRedirectTo(callbackURL, base.origin)

  if (
    callback.origin !== base.origin ||
    callback.username ||
    callback.password ||
    redirectTo !== `${callback.pathname}${callback.search}${callback.hash}`
  ) {
    return Effect.fail(AuthRedirectError.make({}))
  }

  const redirect = new URL(`${AUTH_BASE_PATH}/${viewPaths.auth.redirect}`, base.origin)
  redirect.searchParams.set("redirectTo", redirectTo)
  return Effect.succeed(redirect.toString())
}
