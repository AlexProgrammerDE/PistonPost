import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"

/** An `HttpClient` whose requests go to a test fetch function. */
export function fetchLayer(
  fetch: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>,
) {
  return Layer.mergeAll(
    FetchHttpClient.layer,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A test fetch does not implement the platform's extra fetch members.
    Layer.succeed(FetchHttpClient.Fetch, fetch as typeof globalThis.fetch),
  )
}
