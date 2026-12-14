import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"
import { setAnalyticsConsent } from "@/lib/integrations/posthog-client"

/** Stores the banner choice. It stays alive, so the choice applies after the banner closes. */
export const setAnalyticsConsentAtom = appRuntime.fn(setAnalyticsConsent).pipe(Atom.keepAlive)
