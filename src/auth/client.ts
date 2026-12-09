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

// A fetch plugin runs on every auth request, so per-call fetch options cannot replace it.
const signupAnalyticsClient = {
  id: "pistonpost-signup-analytics",
  fetchPlugins: [
    {
      id: "pistonpost-signup-analytics",
      name: "PistonPost signup analytics",
      hooks: {
        onSuccess: ({ request }) => {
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
      sentinelClient(sentinelIdentifyUrl ? { identifyUrl: sentinelIdentifyUrl } : undefined),
      signupAnalyticsClient,
    ],
  })
}

export const authClient = createPistonPostAuthClient()
