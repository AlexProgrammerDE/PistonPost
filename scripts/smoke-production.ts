import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Config, Console, Effect, Schema } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"

class SmokeCheckError extends Schema.TaggedError<
  SmokeCheckError,
  { readonly brand: unique symbol }
>()("SmokeCheckError", { message: Schema.String }) {}

const smokeFailure = (message: string) => SmokeCheckError.make({ message })

const resultJson = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      origin: Schema.String,
      results: Schema.Array(Schema.Struct({ path: Schema.String, status: Schema.Int })),
    }),
    { space: 2 },
  ),
)

const smokeProduction = Effect.gen(function* () {
  const baseUrl = yield* Config.URL("PRODUCTION_BASE_URL")
  const sampledPost = yield* Config.String("PRODUCTION_SMOKE_POST_SLUG").pipe(
    Config.withDefault(""),
  )
  const client = yield* HttpClient.HttpClient.pipe(Effect.map(HttpClient.withScope))

  /** Reads the status and headers of a path without following redirects, then releases the body. */
  const check = (path: string) =>
    client.get(new URL(path, baseUrl)).pipe(
      Effect.map(({ status, headers }) => ({
        ok: status >= 200 && status < 300,
        status,
        headers,
      })),
      Effect.scoped,
    )

  const paths = ["/", "/auth/sign-in", ...(sampledPost ? [`/post/${sampledPost}`] : [])]

  const health = yield* check("/health")
  if (!health.ok) return yield* smokeFailure(`Health check returned ${health.status.toString()}.`)
  if (health.headers["cache-control"] !== "no-store") {
    return yield* smokeFailure("Health check is missing its no-store policy.")
  }

  const results = yield* Effect.forEach(
    paths,
    Effect.fn(function* (path) {
      const response = yield* check(path)
      if (!response.ok) {
        return yield* smokeFailure(`${path} returned ${response.status.toString()}.`)
      }
      if (!response.headers["content-security-policy"]) {
        return yield* smokeFailure(`${path} is missing Content-Security-Policy.`)
      }
      if (response.headers["x-content-type-options"] !== "nosniff") {
        return yield* smokeFailure(`${path} is missing nosniff.`)
      }
      return { path, status: response.status }
    }),
    { concurrency: "unbounded" },
  )

  const serviceWorker = yield* check("/push-sw.js")
  if (!serviceWorker.ok || !serviceWorker.headers["content-type"]?.includes("javascript")) {
    return yield* smokeFailure(`Service worker is unavailable: ${serviceWorker.status.toString()}.`)
  }
  results.push({ path: "/push-sw.js", status: serviceWorker.status })

  const summary = yield* resultJson({ origin: baseUrl.origin, results })
  yield* Console.log(summary)
  return undefined
})

NodeRuntime.runMain(
  smokeProduction.pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provide(FetchHttpClient.layer),
  ),
)
