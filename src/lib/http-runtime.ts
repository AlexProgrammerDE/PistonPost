import { type Effect, ManagedRuntime } from "effect"
import { FetchHttpClient, type HttpClient } from "effect/http"

const httpRuntime = ManagedRuntime.make(FetchHttpClient.layer)

/** Only the HTTP client is shared. Each caller supplies its own session and cancellation signal. */
export function runHttpEffect<A, E>(
  program: Effect.Effect<A, E, HttpClient.HttpClient>,
  options?: { readonly signal?: AbortSignal },
) {
  return httpRuntime.runPromise(program, options)
}
