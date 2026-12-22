import { dashClient, sentinelClient } from "@better-auth/infra/client"
import { passkeyClient } from "@better-auth/passkey/client"
import type { BetterAuthClientPlugin } from "better-auth/client"
import {
  adminClient,
  emailOTPClient,
  lastLoginMethodClient,
  multiSessionClient,
  oauthPopupClient,
  twoFactorClient,
  usernameClient,
} from "better-auth/client/plugins"
import { createAuthClient } from "better-auth/react"

import { captureAnalyticsEvent } from "@/lib/integrations/posthog-client"

const sentinelIdentifyUrl = import.meta.env.VITE_PUBLIC_BETTER_AUTH_IDENTIFY_URL?.trim()

function recordAuthResult(url: string, success: boolean) {
  const path = url.split("?", 1)[0] ?? ""
  if (
    path.endsWith("/sign-up/email") ||
    path.endsWith("/sign-in/email") ||
    path.endsWith("/sign-in/username")
  ) {
    captureAnalyticsEvent("auth_request_completed", {
      action: path.endsWith("/sign-up/email") ? "sign_up" : "sign_in",
      success,
    })
  }
}

// A fetch plugin runs on every auth request, so per-call fetch options cannot replace it.
const signupAnalyticsClient = {
  id: "pistonpost-signup-analytics",
  fetchPlugins: [
    {
      id: "pistonpost-signup-analytics",
      name: "PistonPost signup analytics",
      hooks: {
        onError: ({ request }) => {
          recordAuthResult(request.url.toString(), false)
        },
        onSuccess: ({ request }) => {
          recordAuthResult(request.url.toString(), true)
          const path = request.url.toString().split("?", 1)[0] ?? ""
          if (path.endsWith("/sign-up/email")) {
            captureAnalyticsEvent("signup_completed", { method: "email" })
          }
        },
      },
    },
  ],
} satisfies BetterAuthClientPlugin

export function createPistonPostAuthClient(baseURL?: string) {
  return createAuthClient({
    baseURL,
    basePath: "/api/auth",
    plugins: [
      oauthPopupClient(),
      usernameClient(),
      emailOTPClient(),
      twoFactorClient(),
      passkeyClient(),
      adminClient(),
      multiSessionClient(),
      lastLoginMethodClient(),
      dashClient(),
      // Sentinel sends a browser fingerprint to Better Auth's hosted service, and it falls back to
      // the global production endpoint without a URL. Only `.env.production` sets the URL, so
      // local development and tests leave Sentinel out.
      ...(sentinelIdentifyUrl ? [sentinelClient({ identifyUrl: sentinelIdentifyUrl })] : []),
      signupAnalyticsClient,
    ],
  })
}

export const authClient = createPistonPostAuthClient()
