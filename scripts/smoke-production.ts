import process from "node:process"

import { Effect } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required.`)
  return value
}

const baseUrl = new URL(required("PRODUCTION_BASE_URL"))

/** Reads the status and headers of a path without following redirects, then releases the body. */
function check(path: string) {
  return Effect.runPromise(
    HttpClient.HttpClient.pipe(
      Effect.map(HttpClient.withScope),
      Effect.flatMap((client) => client.get(new URL(path, baseUrl))),
      Effect.map(({ status, headers }) => ({
        ok: status >= 200 && status < 300,
        status,
        headers,
      })),
      Effect.scoped,
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provide(FetchHttpClient.layer),
    ),
  )
}
const sampledPost = process.env["PRODUCTION_SMOKE_POST_SLUG"]
const paths = ["/", "/auth/sign-in", ...(sampledPost ? [`/post/${sampledPost}`] : [])]

const health = await check("/health")
if (!health.ok) throw new Error(`Health check returned ${health.status.toString()}.`)
if (health.headers["cache-control"] !== "no-store") {
  throw new Error("Health check is missing its no-store policy.")
}

const results = await Promise.all(
  paths.map(async (path) => {
    const response = await check(path)
    if (!response.ok) throw new Error(`${path} returned ${response.status.toString()}.`)
    if (!response.headers["content-security-policy"]) {
      throw new Error(`${path} is missing Content-Security-Policy.`)
    }
    if (response.headers["x-content-type-options"] !== "nosniff") {
      throw new Error(`${path} is missing nosniff.`)
    }
    return { path, status: response.status }
  }),
)

const serviceWorker = await check("/push-sw.js")
if (!serviceWorker.ok || !serviceWorker.headers["content-type"]?.includes("javascript")) {
  throw new Error(`Service worker is unavailable: ${serviceWorker.status.toString()}.`)
}
results.push({ path: "/push-sw.js", status: serviceWorker.status })

process.stdout.write(`${JSON.stringify({ origin: baseUrl.origin, results }, null, 2)}\n`)
