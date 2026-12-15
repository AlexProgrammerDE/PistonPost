import { Effect } from "effect"
import { FetchHttpClient } from "effect/http"

/** A fetch function that a test supplies. */
export type TestFetch = (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>

/**
 * Sends the HTTP requests of an Effect to a test fetch function. Give the test
 * `FetchHttpClient.layer` through the `effectTest` `layer` option. The client reads `Fetch` on
 * each request.
 */
export function withFetch(fetch: TestFetch) {
  return Effect.provideService(
    FetchHttpClient.Fetch,
    Object.assign((input: URL | RequestInfo, init?: RequestInit) => fetch(input, init), {
      preconnect: globalThis.fetch.preconnect,
    }),
  )
}
