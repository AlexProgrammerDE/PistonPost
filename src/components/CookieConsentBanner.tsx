import { useAtomSet } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { setAnalyticsConsentAtom } from "@/lib/analytics-consent-atoms"
import {
  SHOW_COOKIE_PREFERENCES_EVENT,
  useAnalyticsConsent,
} from "@/lib/integrations/cookie-preferences"
import { isPostHogConfigured } from "@/lib/integrations/posthog-client"

export function CookieConsentBanner() {
  const consent = useAnalyticsConsent()
  const setAnalyticsConsent = useAtomSet(setAnalyticsConsentAtom)
  const [reopened, setReopened] = useState(false)
  const [answered, setAnswered] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const open = reopened || (consent === "pending" && !answered)

  useEffect(() => {
    const show = () => {
      if (document.activeElement instanceof HTMLElement) {
        returnFocusRef.current = document.activeElement
      }
      setReopened(true)
    }
    globalThis.addEventListener(SHOW_COOKIE_PREFERENCES_EVENT, show)
    return () => {
      globalThis.removeEventListener(SHOW_COOKIE_PREFERENCES_EVENT, show)
    }
  }, [])

  // A reopened banner takes focus so keyboard users land on the choices.
  useEffect(() => {
    if (reopened) sectionRef.current?.focus()
  }, [reopened])

  if (!isPostHogConfigured() || !open) return null

  const respond = (status: "granted" | "denied") => {
    setAnswered(true)
    setReopened(false)
    setAnalyticsConsent(status)
    returnFocusRef.current?.focus()
    returnFocusRef.current = null
  }

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="cookie-consent-title"
      className="fixed inset-x-3 bottom-3 z-50 flex flex-col gap-3 rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg outline-none sm:left-auto sm:max-w-sm"
    >
      <div className="flex flex-col gap-1">
        <h2 id="cookie-consent-title" className="font-heading text-base font-medium">
          Analytics cookies
        </h2>
        <p className="text-sm text-muted-foreground">
          Can PistonPost use PostHog cookies to see which pages and features get used? If you
          decline, we only count visits without cookies.{" "}
          <Link to="/cookie-policy" className="text-foreground underline underline-offset-2">
            Cookie Policy
          </Link>
        </p>
      </div>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          className="flex-1"
          onClick={() => {
            respond("denied")
          }}
        >
          Decline
        </Button>
        <Button
          variant="secondary"
          className="flex-1"
          onClick={() => {
            respond("granted")
          }}
        >
          Accept
        </Button>
      </div>
    </section>
  )
}
