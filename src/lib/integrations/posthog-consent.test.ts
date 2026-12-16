import { describe, expect } from "bun:test"

import { Effect, Record as EffectRecord, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"
import { readTestBody } from "@/tests/read-test-body"

const token = "phc_test"
const consentKey = `__ph_opt_in_out_${token}`

type Step = "accept" | "none" | "decline" | "accept-then-decline"

// posthog-js reads browser globals when it loads, and Bun shares globals and modules between test
// files. Run the SDK in a child process with a minimal browser environment instead.
const browserScript = `
const store = new Map(JSON.parse(process.env.TEST_STORAGE))
const storage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => void store.set(key, String(value)),
  removeItem: (key) => void store.delete(key),
  clear: () => store.clear(),
  key: (index) => [...store.keys()][index] ?? null,
  get length() { return store.size },
}
const location = new URL("https://post.example/user/alex")
const cookies = new Map()
const document = {
  get cookie() { return [...cookies].map(([name, value]) => name + "=" + value).join("; ") },
  set cookie(value) {
    const [pair] = value.split(";")
    const name = pair.slice(0, pair.indexOf("="))
    const expires = /expires=([^;]+)/i.exec(value)?.[1]
    if (/max-age=0/i.test(value) || (expires && Date.parse(expires) <= Date.now())) cookies.delete(name)
    else cookies.set(name, pair.slice(name.length + 1))
  },
  location, visibilityState: "visible", readyState: "complete", referrer: "", title: "",
  addEventListener() {}, removeEventListener() {}, createElement: () => ({}),
}
Object.assign(globalThis, {
  window: globalThis, localStorage: storage, sessionStorage: storage, document, location,
  navigator: { userAgent: "test" }, screen: { width: 1, height: 1 }, innerWidth: 1, innerHeight: 1,
  addEventListener() {}, removeEventListener() {},
})
const { PostHog } = await import("posthog-js/dist/module.slim")
const { applyAnalyticsConsent, initializePostHogWithConsent, sanitizePostHogCapture } = await import(process.env.TEST_MODULE)
const sent = []
const client = initializePostHogWithConsent(new PostHog(), "${token}", {
  api_host: "https://posthog.invalid",
  advanced_disable_flags: true,
  capture_pageview: "history_change",
  before_send: (capture) => {
    const safe = sanitizePostHogCapture(capture, location)
    if (safe) sent.push({ event: safe.event, distinctId: String(safe.properties.distinct_id), url: safe.properties.$current_url, token: safe.properties.token, host: safe.properties.$host, agent: safe.properties.$raw_user_agent, cookieless: safe.properties.$cookieless_mode })
    return null
  },
})
// Drain the SDK’s next-tick initial pageview before changing consent.
await Bun.sleep(2)
const step = process.env.TEST_STEP
if (step === "accept") applyAnalyticsConsent(client, "${token}", "granted")
if (step === "accept-then-decline") {
  applyAnalyticsConsent(client, "${token}", "granted")
  client.capture("accepted")
}
if (step === "decline" || step === "accept-then-decline") applyAnalyticsConsent(client, "${token}", "denied")
client.capture("probe")
console.log(JSON.stringify({ sent, stored: [...store.keys()].sort(), cookies: [...cookies.keys()] }))
// The SDK keeps flush timers alive, so end the process once the result is printed.
process.exit(0)
`

const browserResultSchema = Schema.fromJsonString(
  Schema.Struct({
    sent: Schema.Array(
      Schema.Struct({
        event: Schema.String,
        distinctId: Schema.String,
        url: Schema.String,
        token: Schema.String,
        host: Schema.String,
        agent: Schema.optional(Schema.String),
        cookieless: Schema.optional(Schema.Boolean),
      }),
    ),
    stored: Schema.Array(Schema.String),
    cookies: Schema.Array(Schema.String),
  }),
)

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const runPostHog = Effect.fn("runPostHog")(function* (
  step: Step,
  storage: Readonly<Record<string, string>> = {},
) {
  const storageJson = yield* encodeJson(EffectRecord.toEntries(storage))
  const child = Bun.spawn([process.execPath, "-e", browserScript], {
    env: {
      ...process.env,
      VITE_PUBLIC_POSTHOG_KEY: "",
      TEST_MODULE: new URL("posthog-client.ts", import.meta.url).pathname,
      TEST_STEP: step,
      TEST_STORAGE: storageJson,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [output, exitCode] = yield* Effect.all(
    [readTestBody(() => new Response(child.stdout).text()), Effect.promise(() => child.exited)],
    { concurrency: "unbounded" },
  )
  expect(exitCode).toBe(0)
  return yield* Schema.decodeUnknownEffect(browserResultSchema)(output.trim().split("\n").at(-1))
})

describe("PostHog consent", () => {
  effectTest("captures and stores nothing before the visitor answers", () =>
    Effect.gen(function* () {
      const result = yield* runPostHog("none")

      expect(result.sent).toEqual([])
      expect(result.stored).toEqual([])
      expect(result.cookies).toEqual([])
    }),
  )

  effectTest("sends a sanitized initial pageview when the visitor accepts", () =>
    Effect.gen(function* () {
      const result = yield* runPostHog("accept")
      expect(result.sent.map(({ event }) => event)).toEqual(["$pageview", "probe"])
      expect(result.sent[0]?.url).toBe("https://post.example/__route/profile")
      expect(result.sent[0]?.token).toBe(token)
    }),
  )

  effectTest("captures without browser identifiers after a decline", () =>
    Effect.gen(function* () {
      const result = yield* runPostHog("decline")

      expect(result.sent.map(({ event }) => event)).toEqual(["$pageview", "probe"])
      expect(result.sent[0]?.distinctId).toBe("$posthog_cookieless")
      for (const event of result.sent) {
        expect(event).toMatchObject({ host: "post.example", agent: "test", cookieless: true })
      }
      expect(result.stored).toEqual([consentKey, `${consentKey}_out_at`])
      expect(result.cookies).toEqual([])
    }),
  )

  effectTest("keeps a stored acceptance across page loads", () =>
    Effect.gen(function* () {
      const result = yield* runPostHog("none", { [consentKey]: "1" })

      expect(result.sent.map(({ event }) => event)).toEqual(["$pageview", "probe"])
      expect(result.sent[0]?.distinctId).not.toBe("$posthog_cookieless")
      expect(result.stored.some((key) => key.startsWith("ph_"))).toBe(true)
    }),
  )

  effectTest("removes stored PostHog identifiers when an acceptance is withdrawn", () =>
    Effect.gen(function* () {
      const result = yield* runPostHog("accept-then-decline", { [`ph_conv_${token}`]: "{}" })

      expect(result.sent.map(({ event }) => event)).toEqual(["$pageview", "accepted", "probe"])
      expect(result.sent[1]?.agent).toBeUndefined()
      expect(result.sent[2]?.agent).toBe("test")
      expect(result.sent[2]?.distinctId).toBe("$posthog_cookieless")
      expect(result.stored).toEqual([consentKey, `${consentKey}_out_at`])
      expect(result.cookies).toEqual([])
    }),
  )
})
