import { type BrowserContext, expect, test as base } from "@playwright/test"
import { Effect, Option } from "effect"

import { runNodeTestPromise } from "../../../src/tests/run-test-effect"

/**
 * Domains of production services: PistonPost itself, its PostHog proxy, PostHog, Better Auth's
 * hosted telemetry and Cloudflare Web Analytics. End-to-end tests must never reach them.
 */
const productionDomains = [
  "pistonmaster.net",
  "posthog.com",
  "better-auth.com",
  "cloudflareinsights.com",
]

export function isProductionHost(hostname: string) {
  return productionDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
}

const parseUrl = Option.liftThrowable((url: string) => new URL(url))

function describeUrl(url: string) {
  return Option.match(parseUrl(url), {
    onNone: () => url,
    onSome: ({ host, pathname }) => `${host}${pathname}`,
  })
}

/**
 * Aborts every request and WebSocket from the context to a production host. Returns the list of
 * blocked requests, so the caller can fail when it is not empty.
 */
const blockProductionHosts = Effect.fn("blockProductionHosts")(function* (context: BrowserContext) {
  const blocked: string[] = []
  yield* Effect.promise(() =>
    context.route(
      (url) => isProductionHost(url.hostname),
      (route) => {
        blocked.push(`${route.request().method()} ${describeUrl(route.request().url())}`)
        return route.abort("blockedbyclient")
      },
    ),
  )
  yield* Effect.promise(() =>
    context.routeWebSocket(
      (url) => isProductionHost(url.hostname),
      (socket) => {
        blocked.push(`WebSocket ${describeUrl(socket.url())}`)
        return socket.close()
      },
    ),
  )
  return blocked
})

/**
 * Fails a test that sends a request to a production host. A test that stubs one of these URLs
 * with `page.route` still passes: page routes run first, so the stubbed request never leaves the
 * browser.
 */
export const test = base.extend<{ productionHostGuard: undefined }>({
  productionHostGuard: [
    ({ context }, provide) =>
      runNodeTestPromise(
        Effect.gen(function* () {
          const blocked = yield* blockProductionHosts(context)
          yield* Effect.promise(() => provide(undefined))
          expect(blocked, "Requests to production hosts").toEqual([])
        }),
      ),
    { auto: true },
  ],
})

export { expect } from "@playwright/test"
