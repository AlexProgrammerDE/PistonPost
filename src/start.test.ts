import { describe, expect } from "bun:test"
import assert from "node:assert/strict"

import { Effect, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { malformedServerFunctionPayload } from "./start"
import { readTestBody } from "./tests/read-test-body"

const checkPayload = malformedServerFunctionPayload

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const endpoint = "http://localhost:3000/_serverFn/example"

describe("server function payload check", () => {
  effectTest("rejects a GET payload that is not JSON with the public invalid input error", () =>
    Effect.gen(function* () {
      const response = yield* checkPayload(new Request(`${endpoint}?payload=garbage`))

      assert.ok(response, "Expected the malformed payload to be rejected.")
      expect(response.status).toBe(400)
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      const body: unknown = yield* readTestBody(() => response.json())
      expect(body).toEqual({
        code: "INVALID_INPUT",
        message: "The request payload could not be read.",
        issues: [],
      })
    }),
  )

  effectTest("rejects a JSON POST body that does not parse", () =>
    Effect.gen(function* () {
      const response = yield* checkPayload(
        new Request(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not json",
        }),
      )

      expect(response?.status).toBe(400)
    }),
  )

  effectTest("lets valid and absent payloads through", () =>
    Effect.gen(function* () {
      const payloadJson = yield* encodeJson({ t: 10, i: 0, p: {}, o: 0 })
      const payload = encodeURIComponent(payloadJson)
      const post = new Request(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: yield* encodeJson({ t: 10 }),
      })

      const withPayload = yield* checkPayload(new Request(`${endpoint}?payload=${payload}`))
      expect(withPayload).toBeNull()
      const withoutPayload = yield* checkPayload(new Request(endpoint))
      expect(withoutPayload).toBeNull()
      const withBody = yield* checkPayload(post)
      expect(withBody).toBeNull()
      const body = yield* readTestBody(() => post.text())
      expect(body).toBe('{"t":10}')
    }),
  )
})

effectTest("rejects a consumed JSON body without dispatching the server function", () =>
  Effect.gen(function* () {
    const post = new Request(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    })
    yield* readTestBody(() => post.text())
    const response = yield* checkPayload(post)
    expect(response?.status).toBe(400)
    expect(response?.headers.get("Cache-Control")).toBe("no-store")
  }),
)
