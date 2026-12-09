import { useSyncExternalStore } from "react"

import {
  readAnalyticsConsent,
  subscribeToAnalyticsConsent,
} from "@/lib/integrations/posthog-client"

export const SHOW_COOKIE_PREFERENCES_EVENT = "pistonpost:show-cookie-preferences"

/** Shows the consent banner again so a visitor can change their choice. */
export function showCookiePreferences() {
  globalThis.dispatchEvent(new Event(SHOW_COOKIE_PREFERENCES_EVENT))
}

/** Reads the stored analytics choice after hydration. It is null during server rendering. */
export function useAnalyticsConsent() {
  return useSyncExternalStore(subscribeToAnalyticsConsent, readAnalyticsConsent, () => null)
}
