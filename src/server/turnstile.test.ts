import { describe, expect, mock, test } from "bun:test"

import { Cause, Deferred, Effect, Exit, Fiber, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"

import { TURNSTILE_ACTIONS } from "@/lib/turnstile"
import { effectTest } from "@/tests/effect-test"
import { type TestFetch, withFetch } from "@/tests/fetch-layer"
import { failedRequest, runTestPromise } from "@/tests/run-test-effect"

import { allowedTurnstileHostnames, verifyTurnstile } from "./turnstile"

/** Sends the program's HTTP requests to a test fetch function. It needs `FetchHttpClient.layer`. */
/** Runs `verifyTurnstile` with its HTTP requests sent to a test fetch function. */
function verify({
  fetch,
  ...input
}: Parameters<typeof verifyTurnstile>[0] & { readonly fetch: TestFetch }) {
  return verifyTurnstile(input).pipe(withFetch(fetch))
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const httpClient = { layer: FetchHttpClient.layer }

const requestBodySchema = Schema.Struct({
  secret: Schema.String,
  response: Schema.String,
  idempotency_key: Schema.String.check(Schema.isUUID()),
})

const input = {
  token: "turnstile-token",
  action: TURNSTILE_ACTIONS.createPost,
  publicAppUrl: "https://post.pistonmaster.net",
  secret: "turnstile-secret",
  idempotencyKey: "e6098a14-7908-4a53-9d67-dcc5b66f8695",
}

function siteverifyResponse(
  overrides: Partial<{
    success: boolean
    hostname: string
    action: string | undefined
  }> = {},
) {
  return Response.json(
    {
      success: true,
      hostname: "post.pistonmaster.net",
      action: TURNSTILE_ACTIONS.createPost,
      ...overrides,
    },
    { headers: { "Content-Type": "application/json" } },
  )
}

describe("Turnstile verification", () => {
  effectTest(
    "validates the provider response, hostname, and action",
    () =>
      Effect.gen(function* () {
        const request = mock<(input: URL | RequestInfo, init?: RequestInit) => Promise<Response>>(
          () => Promise.resolve(siteverifyResponse()),
        )

        const result = yield* verify({ ...input, fetch: request })

        expect(result).toEqual({
          action: TURNSTILE_ACTIONS.createPost,
          hostname: "post.pistonmaster.net",
        })
        expect(request).toHaveBeenCalledTimes(1)
        const [url, init] = request.mock.calls[0] ?? []
        const requestedUrl =
          typeof url === "string" ? url : url instanceof URL ? url.toString() : url?.url
        expect(requestedUrl).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify")
        expect(init?.method).toBe("POST")
        expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json")
        expect(typeof init?.body).toBe("string")
        const body = yield* Schema.decodeEffect(Schema.fromJsonString(requestBodySchema), {
          errors: "all",
        })(typeof init?.body === "string" ? init.body : "")
        expect(body).toEqual({
          secret: input.secret,
          response: input.token,
          idempotency_key: input.idempotencyKey,
        })
      }),
    httpClient,
  )

  effectTest(
    "rejects failed, cross-host, and cross-action tokens",
    () =>
      Effect.gen(function* () {
        const attempts = [
          siteverifyResponse({ success: false }),
          siteverifyResponse({ hostname: "example.com" }),
          siteverifyResponse({ action: TURNSTILE_ACTIONS.createReport }),
        ]

        const exits = yield* Effect.forEach(
          attempts,
          (response) =>
            Effect.exit(verify({ ...input, fetch: () => Promise.resolve(response.clone()) })),
          { concurrency: "unbounded" },
        )
        for (const exit of exits) {
          expect(Exit.isFailure(exit)).toBeTrue()
          const json = yield* encodeJson(exit)
          expect(json).not.toContain(input.token)
          expect(json).not.toContain(input.secret)
        }
      }),
    httpClient,
  )

  test("accepts Cloudflare test-key responses during local development", () => {
    expect(allowedTurnstileHostnames("http://localhost:3000")).toEqual(
      new Set(["localhost", "example.com"]),
    )
    expect(allowedTurnstileHostnames("http://127.0.0.1:3000")).toEqual(
      new Set(["127.0.0.1", "example.com"]),
    )
  })

  effectTest(
    "accepts Cloudflare's actionless test response only with its test secret",
    () =>
      Effect.gen(function* () {
        const testResponse = siteverifyResponse({ hostname: "example.com", action: undefined })
        const localInput = {
          ...input,
          publicAppUrl: "http://localhost:3000",
          secret: "1x0000000000000000000000000000000AA",
          fetch: () => Promise.resolve(testResponse.clone()),
        }

        const result = yield* verify(localInput)
        expect(result).toEqual({
          action: TURNSTILE_ACTIONS.createPost,
          hostname: "example.com",
        })

        const productionSecretExit = yield* Effect.exit(
          verify({ ...localInput, secret: input.secret }),
        )
        expect(Exit.isFailure(productionSecretExit)).toBeTrue()
      }),
    httpClient,
  )

  effectTest(
    "wraps provider and response failures without leaking credentials",
    () =>
      Effect.gen(function* () {
        const attempts = [
          () => failedRequest(new Error(`provider exposed ${input.secret}`)),
          () => Promise.resolve(new Response("not json")),
          () => Promise.resolve(new Response(null, { status: 503 })),
        ]

        const exits = yield* Effect.forEach(
          attempts,
          (request) => Effect.exit(verify({ ...input, fetch: request })),
          { concurrency: "unbounded" },
        )
        for (const exit of exits) {
          expect(Exit.isFailure(exit)).toBeTrue()
          const json = yield* encodeJson(exit)
          expect(json).not.toContain(input.token)
          expect(json).not.toContain(input.secret)
        }
      }),
    httpClient,
  )
})

effectTest(
  "cancels a pending response body when its caller is interrupted",
  () =>
    Effect.gen(function* () {
      const bodyRead = yield* Deferred.make<undefined>()
      let aborted = false
      const result = yield* Effect.forkChild(
        verify({
          ...input,
          fetch: (_url, init) => {
            const stream = new ReadableStream<Uint8Array>(
              {
                pull(body) {
                  init?.signal?.addEventListener(
                    "abort",
                    () => {
                      aborted = true
                      body.error(new Error("aborted"))
                    },
                    { once: true },
                  )
                  return bodyRead.pipe(Deferred.succeed(undefined), Effect.asVoid, runTestPromise)
                },
              },
              { highWaterMark: 0 },
            )
            return Promise.resolve(new Response(stream))
          },
        }),
      )
      yield* Deferred.await(bodyRead)
      yield* Fiber.interrupt(result)
      const exit = yield* Fiber.await(result)
      expect(aborted).toBe(true)
      expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true)
    }),
  httpClient,
)

effectTest(
  "the provider deadline aborts the transport without retrying",
  () =>
    Effect.gen(function* () {
      let attempts = 0
      let aborted = false
      const started = yield* Deferred.make<undefined>()
      const fiber = yield* Effect.forkChild(
        verify({
          ...input,
          fetch: (_url, init) =>
            started.pipe(
              Deferred.succeed(undefined),
              Effect.andThen(
                Effect.callback<Response>((resume) => {
                  attempts++
                  init?.signal?.addEventListener(
                    "abort",
                    () => {
                      aborted = true
                      resume(Effect.interrupt)
                    },
                    { once: true },
                  )
                }),
              ),
              runTestPromise,
            ),
        }).pipe(Effect.exit),
      )
      yield* Deferred.await(started)
      yield* TestClock.adjust("10 seconds")
      const exit = yield* Fiber.join(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit))
        expect(exit.cause.pipe(Cause.findErrorOption, Option.getOrUndefined)).toMatchObject({
          reason: "provider",
        })
      expect(attempts).toBe(1)
      expect(aborted).toBe(true)
    }),
  { ...httpClient, testServices: true },
)
