import { viewPaths } from "@better-auth-ui/core"
import { dashPlugin } from "@better-auth-ui/core/plugins/dash"
import { Record } from "effect"

const dashSettingsPathSegment = dashPlugin({ organization: false }).viewPaths.settings.activity

/** Needs the hosted Better Auth service. See the root loader's accountActivity flag. */
export const accountActivitySettingsView = dashSettingsPathSegment

const productSettingsPathSegments = {
  profile: "profile",
  notifications: "notifications",
} as const

// Spreading the interface gives Record.values an index signature. Plugins add optional paths.
export const validSettingsPathSegments = new Set([
  ...Record.values<string, unknown>({ ...viewPaths.settings }).filter(
    (path: unknown) => typeof path === "string",
  ),
  dashSettingsPathSegment,
  ...Record.values(productSettingsPathSegments),
])

export const settingsViews = [
  { value: productSettingsPathSegments.profile, label: "Profile" },
  { value: viewPaths.settings.account, label: "Account" },
  { value: viewPaths.settings.security, label: "Security" },
  { value: productSettingsPathSegments.notifications, label: "Notifications" },
  { value: dashSettingsPathSegment, label: "Activity" },
] as const

export function getVisibleSettingsViews(accountActivity: boolean) {
  return settingsViews.filter(
    (view) => accountActivity || view.value !== accountActivitySettingsView,
  )
}
