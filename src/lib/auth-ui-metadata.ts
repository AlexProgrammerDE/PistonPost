import { viewPaths } from "@better-auth-ui/core"
import { Record } from "effect"

import { emailOtpPlugin } from "@/lib/auth/email-otp-plugin"
import { twoFactorPlugin } from "@/lib/auth/two-factor-plugin"

const emailOtpViewPaths = emailOtpPlugin().viewPaths.auth
export const emailCodeSignInPath = emailOtpViewPaths.emailOtp
const twoFactorViewPaths = twoFactorPlugin().viewPaths.auth

// Spreading the interface gives Record.values an index signature. Plugins add optional paths.
export const validAuthPathSegments = new Set([
  ...Record.values<string, unknown>({ ...viewPaths.auth }).filter(
    (path: unknown) => typeof path === "string",
  ),
  ...Record.values(emailOtpViewPaths),
  ...Record.values(twoFactorViewPaths),
])

// Each label names the page title and heading, so it matches the visible view.
const authViewLabels = new Map([
  [viewPaths.auth.callback, "Finishing sign-in"],
  [viewPaths.auth.error, "Sign-in problem"],
  [viewPaths.auth.redirect, "Redirecting"],
  [viewPaths.auth.signIn, "Sign in"],
  [viewPaths.auth.signUp, "Sign up"],
  [viewPaths.auth.forgotPassword, "Forgot password"],
  [viewPaths.auth.resetPassword, "Reset password"],
  [viewPaths.auth.resetLinkSent, "Check your email"],
  [viewPaths.auth.signOut, "Sign out"],
  [viewPaths.auth.verifyEmail, "Verify email"],
  [emailOtpViewPaths.emailOtp, "Email me a sign-in code"],
  [twoFactorViewPaths.twoFactor, "Two-factor verification"],
])

export function getAuthViewLabel(value: string) {
  return authViewLabels.get(value) ?? "Account access"
}
