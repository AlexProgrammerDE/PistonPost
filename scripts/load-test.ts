import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Config, Console, Duration, Effect, Number as EffectNumber, Runtime, Schema } from "effect"
import { FetchHttpClient, HttpBody, HttpClient, HttpClientRequest } from "effect/http"

type Options = {
  baseUrl: string
  requests: number
  concurrency: number
  post?: string
}

type Scenario = {
  name: string
  path: string
  method: "GET" | "POST"
  body?: string
}

class LoadTestOptionError extends Schema.TaggedError<
  LoadTestOptionError,
  { readonly brand: unique symbol }
>()("LoadTestOptionError", { message: Schema.String }) {}

/** Ends the run with exit code 1 after the report is printed. */
class LoadTestFailed extends Schema.TaggedError<
  LoadTestFailed,
  { readonly brand: unique symbol }
>()("LoadTestFailed", { failures: Schema.Int }) {
  // The report already shows which scenarios failed.
  override readonly [Runtime.errorReported] = false
}

const optionError = (message: string) => LoadTestOptionError.make({ message })

function valueAfter(args: readonly string[], index: number, flag: string) {
  const value = args[index + 1]
  if (!value || value.startsWith("--")) return Effect.fail(optionError(`${flag} requires a value.`))
  return Effect.succeed(value)
}

const parseOptions = Effect.fn("LoadTest.parseOptions")(function* (args: readonly string[]) {
  const options: Options = {
    baseUrl: "http://localhost:3000",
    requests: 100,
    concurrency: 10,
  }
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]
    if (flag === "--base-url") options.baseUrl = yield* valueAfter(args, index++, flag)
    else if (flag === "--requests") {
      const value = yield* valueAfter(args, index++, flag)
      options.requests = Number(value)
    } else if (flag === "--concurrency") {
      const value = yield* valueAfter(args, index++, flag)
      options.concurrency = Number(value)
    } else if (flag === "--post") options.post = yield* valueAfter(args, index++, flag)
    else return yield* optionError(`Unknown load-test option ${flag ?? "none"}.`)
  }
  if (!Number.isInteger(options.requests) || options.requests < 1 || options.requests > 10_000) {
    return yield* optionError("--requests must be an integer from 1 to 10000.")
  }
  if (
    !Number.isInteger(options.concurrency) ||
    options.concurrency < 1 ||
    options.concurrency > 100
  ) {
    return yield* optionError("--concurrency must be an integer from 1 to 100.")
  }
  return options
})

function percentile(values: number[], fraction: number) {
  const sorted = values.toSorted(EffectNumber.Order)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0
}

// An empty variable counts as unset, like a missing one.
const optionalEnv = (name: string) => Config.String(name).pipe(Config.withDefault(""))

const decodeJsonBody = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

const reportJson = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      target: Schema.String,
      reports: Schema.Array(
        Schema.Struct({
          scenario: Schema.String,
          requests: Schema.Int,
          failures: Schema.Int,
          requestsPerSecond: Schema.Finite,
          p50Milliseconds: Schema.Finite,
          p95Milliseconds: Schema.Finite,
        }),
      ),
    }),
    { space: 2 },
  ),
)

const runScenario = Effect.fn("LoadTest.runScenario")(function* (
  options: Options,
  scenario: Scenario,
  sessionCookie: string,
) {
  const client = yield* HttpClient.HttpClient
  const headers: Record<string, string> = {}
  if (scenario.method === "POST") headers["origin"] = new URL(options.baseUrl).origin
  if (sessionCookie) headers["cookie"] = sessionCookie
  const request = HttpClientRequest.make(scenario.method)(new URL(scenario.path, options.baseUrl), {
    headers,
    ...(scenario.body === undefined
      ? {}
      : { body: HttpBody.text(scenario.body, "application/json") }),
  })
  // A failed request counts against the scenario but does not stop the run.
  const send = client.execute(request).pipe(
    Effect.flatMap((response) => Effect.as(response.arrayBuffer, response.status >= 400)),
    Effect.orElseSucceed(() => true),
    Effect.timed,
  )
  const [elapsed, results] = yield* Effect.timed(
    Effect.forEach(Array.from({ length: options.requests }), () => send, {
      concurrency: options.concurrency,
    }),
  )
  const durations = results.map(([duration]) => Duration.toMillis(duration))
  return {
    scenario: scenario.name,
    requests: durations.length,
    failures: results.filter(([, failed]) => failed).length,
    requestsPerSecond: EffectNumber.round(
      (durations.length / Duration.toMillis(elapsed)) * 1000,
      1,
    ),
    p50Milliseconds: EffectNumber.round(percentile(durations, 0.5), 1),
    p95Milliseconds: EffectNumber.round(percentile(durations, 0.95), 1),
  }
})

const loadTest = Effect.gen(function* () {
  const options = yield* parseOptions(Bun.argv.slice(2))
  const sessionCookie = yield* optionalEnv("LOAD_TEST_SESSION_COOKIE")
  const scenarios: Scenario[] = [
    { name: "feed", path: "/", method: "GET" },
    { name: "auth-initiation", path: "/auth/sign-in", method: "GET" },
    ...(options.post
      ? [{ name: "post-detail", path: `/post/${options.post}`, method: "GET" } as const]
      : []),
  ]

  const mutationConfiguration = [
    [
      "reaction",
      yield* optionalEnv("LOAD_TEST_REACTION_PATH"),
      yield* optionalEnv("LOAD_TEST_REACTION_BODY"),
    ],
    [
      "comment",
      yield* optionalEnv("LOAD_TEST_COMMENT_PATH"),
      yield* optionalEnv("LOAD_TEST_COMMENT_BODY"),
    ],
  ] as const
  for (const [name, path, body] of mutationConfiguration) {
    if (path && body && sessionCookie) {
      yield* decodeJsonBody(body)
      scenarios.push({ name, path, method: "POST", body })
    }
  }

  const reports = yield* Effect.forEach(
    scenarios,
    (scenario) => runScenario(options, scenario, sessionCookie),
    { concurrency: "unbounded" },
  )
  const summary = yield* reportJson({ target: new URL(options.baseUrl).origin, reports })
  yield* Console.log(summary)

  const failures = reports.reduce((total, report) => total + report.failures, 0)
  if (failures > 0) return yield* LoadTestFailed.make({ failures })
  return undefined
})

NodeRuntime.runMain(
  loadTest.pipe(
    // Report redirects as responses instead of following them.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provide(FetchHttpClient.layer),
  ),
)
