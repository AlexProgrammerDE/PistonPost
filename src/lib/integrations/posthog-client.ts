import { pipe, Effect, Option, Record, Result, Schema } from "effect"
import * as Predicate from "effect/Predicate"
import type { CaptureResult, PostHog, PostHogConfig, Properties } from "posthog-js/dist/module.slim"

import { runEffectBoundary } from "@/lib/effect-boundary"
import {
  analyticsEventPropertyNames,
  analyticsEvents,
  type AnalyticsEventName,
  type AnalyticsEventProperties,
} from "@/lib/integrations/analytics-events"
import { parseUrl } from "@/lib/url"

// Only `.env.production` sets these, so local development and tests never reach production
// analytics. PostHog stays off unless both are set.
// A local preview can serve the production bundle with the real project key.
const POSTHOG_HOST =
  typeof window === "undefined" || globalThis.location.origin === "https://post.pistonmaster.net"
    ? import.meta.env.VITE_PUBLIC_POSTHOG_HOST?.trim() || undefined
    : undefined
const POSTHOG_KEY = POSTHOG_HOST ? import.meta.env.VITE_PUBLIC_POSTHOG_KEY?.trim() : undefined
const POSTHOG_UI_HOST = "https://eu.posthog.com"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

export type AnalyticsConsent = "granted" | "denied" | "pending"

const CONSENT_CHANGE_EVENT = "pistonpost:analytics-consent-change"
// The cookie the earlier consent banner set. It no longer decides anything.
const LEGACY_CONSENT_COOKIE_NAME = "pistonpost_cookie_consent"

/** PostHog's own consent key, so the banner and the SDK read the same stored choice. */
function postHogConsentKey(token: string) {
  return `__ph_opt_in_out_${token}`
}

function browserSendsDoNotTrack() {
  const signal = globalThis.navigator.doNotTrack
  return signal === "1" || signal === "yes"
}

/**
 * Reads the stored analytics choice without waiting for posthog-js. A Do Not Track signal counts
 * as declining, matching `respect_dnt` in the SDK.
 */
export function readAnalyticsConsent(): AnalyticsConsent {
  if (!POSTHOG_KEY || typeof window === "undefined") return "pending"
  if (browserSendsDoNotTrack()) return "denied"
  const key = postHogConsentKey(POSTHOG_KEY)
  // Blocked or malformed storage behaves like a first visit.
  const raw = Result.getOrNull(Result.try(() => globalThis.localStorage.getItem(key)))
  if (raw === null) return "pending"
  const stored = decodeJson(raw)
  if (Option.isNone(stored)) return "pending"
  const value = String(stored.value).toLowerCase()
  if (value === "1" || value === "true" || value === "yes") return "granted"
  if (value === "0" || value === "false" || value === "no") return "denied"
  return "pending"
}

export function subscribeToAnalyticsConsent(onChange: () => void) {
  globalThis.addEventListener(CONSENT_CHANGE_EVENT, onChange)
  globalThis.addEventListener("storage", onChange)
  return () => {
    globalThis.removeEventListener(CONSENT_CHANGE_EVENT, onChange)
    globalThis.removeEventListener("storage", onChange)
  }
}

/**
 * Starts a PostHog client that waits for a consent choice. Until then it captures and stores
 * nothing. Accepting turns on normal PostHog persistence. Declining clears it and switches to
 * cookieless capture, which PostHog identifies with a server-side hash instead of browser storage.
 */
export function initializePostHogWithConsent(
  client: PostHog,
  token: string,
  config: Partial<PostHogConfig>,
) {
  client.init(token, { ...config, cookieless_mode: "on_reject" })
  return client
}

// PostHog names its entries ph_<token>_* and ph_<feature>_<token>, such as ph_conv_<token>.
function removePostHogStorage(storage: Storage, token: string) {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
  for (const key of keys) {
    if (key?.startsWith("ph_") && key.includes(token)) storage.removeItem(key)
  }
}

/** Applies a banner choice to a started client. Declining removes what PostHog stored. */
export function applyAnalyticsConsent(
  client: PostHog,
  token: string,
  status: "granted" | "denied",
) {
  if (status === "granted") {
    client.opt_in_capturing({ captureEventName: false })
    return
  }
  client.opt_out_capturing()
  // Opting out clears PostHog's persistence but leaves the tab ID in session storage. Blocked
  // storage holds nothing to remove.
  Result.try(() => {
    removePostHogStorage(globalThis.sessionStorage, token)
    removePostHogStorage(globalThis.localStorage, token)
  })
}

const sensitivePropertyName =
  /(?:comment|content|element|email|error|exception|hash|href|message|name|path|post|query|referr|search|stack|text|title|url|user.agent)/iu

export function classifyAnalyticsPath(pathname: string) {
  if (pathname === "/") return "home"
  if (pathname === "/following") return "following"
  if (pathname === "/privacy") return "privacy"
  if (pathname === "/terms") return "terms"
  if (pathname === "/cookie-policy") return "cookie-policy"
  if (pathname === "/external") return "external"

  if (pathname === "/posts/new") return "account-post-new"
  if (pathname === "/posts" || pathname.startsWith("/posts/")) return "account-posts"
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "account-settings"

  if (pathname.startsWith("/post/") && pathname.endsWith("/edit")) return "post-edit"
  if (pathname.startsWith("/post/")) return "post"
  if (pathname.startsWith("/tag/")) return "tag"
  if (pathname.startsWith("/user/")) return "profile"
  if (pathname.startsWith("/auth")) return "auth"
  if (pathname.startsWith("/admin")) return "admin"
  if (pathname.startsWith("/media/")) return "media"

  return "other"
}

type AnalyticsLocation = { readonly origin: string; readonly pathname: string }

// Hashed build assets are not user data, and exception stack frames need them for source maps.
const BUILD_ASSET_PATH = "/assets/"

/**
 * Reduces a link or resource URL to something without user data. Same-origin pages become their
 * route class, build assets keep their path, and other sites keep only their origin.
 */
export function sanitizeAnalyticsUrl(value: string, location: AnalyticsLocation) {
  const url = Option.getOrUndefined(parseUrl(value, location.origin))
  if (!url) return ""
  if (url.origin !== location.origin) return url.protocol.startsWith("http") ? url.origin : ""
  if (url.pathname.startsWith(BUILD_ASSET_PATH)) return `${url.origin}${url.pathname}`
  return `${url.origin}/__route/${classifyAnalyticsPath(url.pathname)}`
}

const absoluteUrlPattern = /https?:\/\/[^\s"'()<>]+/gu
// Matches `href="..."` and `attr__href="..."` entries in an autocapture elements chain. Quotes
// inside values are escaped as `\"`.
const elementsChainHrefPattern = /\b((?:attr__)?href)="((?:\\"|[^"])*)"/gu

function sanitizeElementsChain(chain: string, location: AnalyticsLocation) {
  return chain.replaceAll(
    elementsChainHrefPattern,
    (_match, name: string, value: string) =>
      `${name}="${sanitizeAnalyticsUrl(value.replaceAll(String.raw`\"`, '"'), location)}"`,
  )
}

function sanitizeExceptionValue(value: unknown, location: AnalyticsLocation): unknown {
  if (typeof value === "string") {
    return value.replaceAll(absoluteUrlPattern, (url) => sanitizeAnalyticsUrl(url, location))
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeExceptionValue(item, location))
  if (Predicate.isObject(value)) {
    return pipe(
      value,
      Record.map((item) => sanitizeExceptionValue(item, location)),
    )
  }
  return value
}

// Exception reports keep the error type, message, and stack frames, with URLs reduced above.
const exceptionProperties = new Set([
  "$exception_list",
  "$exception_level",
  "$exception_types",
  "$exception_values",
  "$exception_type",
  "$exception_message",
])

const validSubmissionFailure = Schema.is(analyticsEvents.post_submission_failed)

export function sanitizePostHogCapture(
  capture: CaptureResult | null,
  location: AnalyticsLocation,
): CaptureResult | null {
  if (!capture) return null
  // The field names alone cannot prevent an accidental free-text error or draft value.
  if (capture.event === "post_submission_failed" && !validSubmissionFailure(capture.properties))
    return null

  const route = classifyAnalyticsPath(location.pathname)
  const routePath = `/__route/${route}`
  const properties: Properties = {}
  const catalogProperties = analyticsEventPropertyNames(capture.event)

  for (const [name, value] of Record.toEntries<string, unknown>(capture.properties)) {
    if (catalogProperties?.has(name)) properties[name] = value
    else if (name === "$elements_chain" && typeof value === "string") {
      properties[name] = sanitizeElementsChain(value, location)
    } else if (capture.event === "$exception" && exceptionProperties.has(name)) {
      properties[name] = sanitizeExceptionValue(value, location)
    } else if (
      !sensitivePropertyName.test(name) &&
      (!catalogProperties || name.startsWith("$") || name === "token" || name === "distinct_id")
    ) {
      properties[name] = value
    }
  }

  // PostHog drops cookieless events without the browser input for its daily hash.
  if (
    capture.properties["$cookieless_mode"] === true &&
    capture.properties["distinct_id"] === "$posthog_cookieless" &&
    typeof capture.properties["$raw_user_agent"] === "string"
  ) {
    properties["$raw_user_agent"] = capture.properties["$raw_user_agent"]
  }

  properties["$current_url"] = new URL(routePath, location.origin).toString()
  properties["$pathname"] = routePath
  properties["route"] = route
  // Skip PostHog's GeoIP enrichment so events never gain city, postcode, or coordinates.
  properties["$geoip_disable"] = true

  return {
    uuid: capture.uuid,
    event: capture.event,
    properties,
    ...(capture.timestamp ? { timestamp: capture.timestamp } : {}),
  }
}

export function isPostHogConfigured() {
  return Boolean(POSTHOG_KEY)
}

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
class PostHogError extends Schema.TaggedError<PostHogError, { readonly brand: unique symbol }>()(
  "PostHogError",
  { cause: Schema.Unknown },
) {}

const initializePostHog = Effect.gen(function* () {
  if (typeof window === "undefined" || !POSTHOG_KEY || !POSTHOG_HOST) return null

  // oxlint-disable-next-line unicorn/no-document-cookie -- Cookie Store is unavailable in the supported Safari versions.
  document.cookie = `${LEGACY_CONSENT_COOKIE_NAME}=; Max-Age=0; Path=/; SameSite=Lax`

  // Load the SDK only when analytics is configured, and keep it out of the entry bundle either way.
  const [{ posthog: client }, { AnalyticsExtensions, ErrorTrackingExtensions, ToolbarExtensions }] =
    yield* Effect.all(
      [
        Effect.tryPromise({
          try: () => import("posthog-js/dist/module.slim"),
          catch: (cause) => PostHogError.make({ cause }),
        }),
        Effect.tryPromise({
          try: () => import("posthog-js/dist/extension-bundles"),
          catch: (cause) => PostHogError.make({ cause }),
        }),
      ],
      { concurrency: "unbounded" },
    )

  return initializePostHogWithConsent(client, POSTHOG_KEY, {
    __extensionClasses: {
      ...ToolbarExtensions,
      ...ErrorTrackingExtensions,
      autocapture: AnalyticsExtensions.autocapture,
      historyAutocapture: AnalyticsExtensions.historyAutocapture,
    },
    api_host: POSTHOG_HOST,
    ui_host: POSTHOG_UI_HOST,
    defaults: "2026-01-30",
    // Keep PostHog's cookie on this host instead of every pistonmaster.net site.
    cross_subdomain_cookie: false,
    person_profiles: "never",
    respect_dnt: true,
    // Element text and attributes stay masked, and the sanitizer reduces link targets in the
    // elements chain to route classes or origins.
    autocapture: true,
    capture_pageview: "history_change",
    capture_pageleave: false,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    },
    capture_heatmaps: false,
    capture_performance: false,
    disable_session_recording: true,
    disable_surveys: true,
    advanced_disable_flags: true,
    rageclick: false,
    save_campaign_params: false,
    save_referrer: false,
    mask_all_element_attributes: true,
    mask_all_text: true,
    before_send: (capture) => sanitizePostHogCapture(capture, globalThis.location),
  })
})

/**
 * Buffer a short burst during SDK startup without delaying a completed mutation.
 * Keep the earliest events, then release all references even if startup fails.
 */
export function makeCaptureBuffer(capacity: number) {
  type Capture = (client: PostHog) => Effect.Effect<void>
  const pending: Capture[] = []
  let ready: PostHog | null | undefined
  return {
    offer: (capture: Capture) =>
      Effect.suspend(() => {
        if (ready) return capture(ready)
        if (ready === undefined && pending.length < capacity) pending.push(capture)
        return Effect.void
      }),
    finish: (client: PostHog | null) =>
      Effect.suspend(() => {
        ready = client
        const events = pending.splice(0)
        return client
          ? Effect.forEach(events, (capture) => capture(client), { concurrency: 1, discard: true })
          : Effect.void
      }),
  }
}
const captureBuffer = makeCaptureBuffer(32)

/** PostHog starts loading once, at import, and every caller shares the result. A failed load leaves it null. */
const postHogReady = runEffectBoundary(
  initializePostHog.pipe(
    Effect.catchCause(() => Effect.succeed(null)),
    Effect.tap(captureBuffer.finish),
  ),
)

const postHogClient = Effect.promise(() => postHogReady)

/** Stores the visitor's banner choice and applies it to PostHog. */
export const setAnalyticsConsent = Effect.fn("Analytics.setConsent")(function* (
  status: "granted" | "denied",
) {
  if (!POSTHOG_KEY || typeof window === "undefined") return

  const client = yield* postHogClient
  if (client) applyAnalyticsConsent(client, POSTHOG_KEY, status)
  else {
    // A blocked SDK still remembers the choice, so the banner does not return on every page.
    // Without storage the banner asks again on the next visit.
    yield* Effect.try({
      try: () => {
        globalThis.localStorage.setItem(
          postHogConsentKey(POSTHOG_KEY),
          status === "granted" ? "1" : "0",
        )
      },
      catch: (cause) => PostHogError.make({ cause }),
    }).pipe(Effect.catch(() => Effect.logDebug("Consent storage failed")))
  }
  globalThis.dispatchEvent(new Event(CONSENT_CHANGE_EVENT))
})

export const captureAnalyticsEventEffect = <Name extends AnalyticsEventName>(
  name: Name,
  properties: AnalyticsEventProperties<Name>,
) =>
  captureBuffer.offer((client) =>
    Effect.try({
      try: () => {
        client.capture(name, { ...properties })
      },
      catch: (cause) => PostHogError.make({ cause }),
    }).pipe(Effect.catchTag("PostHogError", () => Effect.logDebug("Analytics capture failed"))),
  )

/**
 * Captures a catalog event. PostHog drops it while the consent choice is pending, and it is a no-op
 * on the server or when PostHog is not configured.
 */
export function captureAnalyticsEvent<Name extends AnalyticsEventName>(
  name: Name,
  properties: AnalyticsEventProperties<Name>,
) {
  if (!POSTHOG_KEY || typeof window === "undefined") return

  // Better Auth fetch hooks, React event handlers and TanStack Query callbacks call this
  // synchronously and do not wait. A failed capture is dropped.
  void runEffectBoundary(captureAnalyticsEventEffect(name, properties))
}
