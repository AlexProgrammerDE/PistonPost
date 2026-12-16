import { describe, expect, it } from "bun:test"

import { Effect } from "effect"
import { TestClock } from "effect/testing"

import { effectTest } from "@/tests/effect-test"
import { jsonText } from "@/tests/json-text"
import { utcDate } from "@/tests/test-time"

import { decodeStreamWebhookPayload, verifyStreamWebhook } from "./stream-webhook"

const signature = Effect.fnUntraced(function* (body: string, time: number, secret: string) {
  const key = yield* Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  )
  const signed = yield* Effect.promise(() =>
    crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${time.toString()}.${body}`)),
  )
  const digest = new Uint8Array(signed)
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")
  return `time=${time.toString()},sig1=${hex}`
})

// A fixed delivery time. The test clock is set to it before each verification.
const deliveredAt = utcDate("2026-07-16T12:00:00.000Z").getTime()

const verifyAt = Effect.fn("verifyAt")(function* (
  now: number,
  body: string,
  header: string | null,
) {
  yield* TestClock.setTime(now)
  return yield* verifyStreamWebhook(body, header, "webhook-secret")
})

describe("Stream webhook verification", () => {
  effectTest(
    "accepts an intact, recent body",
    () =>
      Effect.gen(function* () {
        const time = Math.floor(deliveredAt / 1000)
        const body = '{"uid":"video-one","readyToStream":true}'
        const header = yield* signature(body, time, "webhook-secret")

        const verified = yield* verifyAt(deliveredAt, body, header)
        expect(verified).toBeTrue()
      }),
    { testServices: true },
  )

  effectTest(
    "rejects changed bodies and stale timestamps",
    () =>
      Effect.gen(function* () {
        const staleTime = Math.floor((deliveredAt - 10 * 60 * 1000) / 1000)
        const body = '{"uid":"video-one"}'
        const currentHeader = yield* signature(
          body,
          Math.floor(deliveredAt / 1000),
          "webhook-secret",
        )
        const staleHeader = yield* signature(body, staleTime, "webhook-secret")

        const changed = yield* verifyAt(deliveredAt, `${body}\n`, currentHeader)
        expect(changed).toBeFalse()
        const stale = yield* verifyAt(deliveredAt, body, staleHeader)
        expect(stale).toBeFalse()
        const unsigned = yield* verifyAt(deliveredAt, body, null)
        expect(unsigned).toBeFalse()
      }),
    { testServices: true },
  )
})

describe("Stream webhook payload", () => {
  it("records duration, size, and dimensions from a ready video", () => {
    const body = jsonText({
      uid: "video-one",
      readyToStream: true,
      status: { state: "ready" },
      duration: 5.5,
      size: 383_631,
      input: { width: 560, height: 320 },
    })

    expect(decodeStreamWebhookPayload(body)).toEqual({
      uid: "video-one",
      readyToStream: true,
      state: "ready",
      errorReasonText: undefined,
      durationMilliseconds: 5500,
      byteSize: 383_631,
      width: 560,
      height: 320,
    })
  })

  it("accepts an error notification whose duration and dimensions are still unknown", () => {
    // Stream sends -1 for a duration or input dimension that it could not read.
    const body = jsonText({
      uid: "video-one",
      readyToStream: false,
      status: { state: "error", errorReasonText: "The file is not a video." },
      duration: -1,
      size: 1024,
      input: { width: -1, height: -1 },
    })

    expect(decodeStreamWebhookPayload(body)).toEqual({
      uid: "video-one",
      readyToStream: false,
      state: "error",
      errorReasonText: "The file is not a video.",
      durationMilliseconds: undefined,
      byteSize: 1024,
      width: undefined,
      height: undefined,
    })
  })

  it("rejects malformed bodies", () => {
    expect(decodeStreamWebhookPayload("{")).toBeNull()
    expect(decodeStreamWebhookPayload(jsonText({ uid: "", readyToStream: true }))).toBeNull()
  })
})
