import { describe, expect, mock, test } from "bun:test"

import { Effect, Exit, Schema } from "effect"
import { FetchHttpClient } from "effect/http"

import { effectTest } from "@/tests/effect-test"
import { type TestFetch, withFetch } from "@/tests/fetch-layer"
import { utcDate } from "@/tests/test-time"

import {
  createStreamDirectUpload,
  isStreamNotFoundError,
  streamUploadMetadata,
} from "./stream-direct-upload"

/** Sends the program's HTTP requests to a test fetch function. It needs `FetchHttpClient.layer`. */
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const httpClient = { layer: FetchHttpClient.layer }

/** Runs `createStreamDirectUpload` with its HTTP requests sent to a test fetch function. */
function create({
  fetch,
  ...input
}: Parameters<typeof createStreamDirectUpload>[0] & { readonly fetch: TestFetch }) {
  return createStreamDirectUpload(input).pipe(withFetch(fetch))
}

const input = {
  accountId: "0123456789abcdef0123456789abcdef",
  apiToken: "stream-token",
  byteSize: 250_000_000,
  creator: "user-1",
  filename: "weekend clip 🎉.mp4",
  expiresAt: utcDate("2026-07-16T12:00:00.000Z"),
  scheduledDeletion: utcDate("2026-08-16T12:00:00.000Z"),
  thumbnailTimestampPct: 0.7,
}

describe("Stream direct uploads", () => {
  effectTest(
    "creates a constrained direct TUS upload without exposing credentials",
    () =>
      Effect.gen(function* () {
        const request = mock<(input: URL | RequestInfo, init?: RequestInit) => Promise<Response>>(
          () =>
            Promise.resolve(
              new Response(null, {
                status: 201,
                headers: {
                  Location: "https://upload.videodelivery.net/upload-id",
                  "stream-media-id": "stream-id",
                },
              }),
            ),
        )

        const result = yield* create({ ...input, fetch: request })

        expect(result).toEqual({
          uploadUrl: "https://upload.videodelivery.net/upload-id",
          streamUid: "stream-id",
        })
        expect(request).toHaveBeenCalledTimes(1)
        const [url, init] = request.mock.calls[0] ?? []
        const requestedUrl =
          typeof url === "string" ? url : url instanceof URL ? url.toString() : url?.url
        expect(requestedUrl).toBe(
          `https://api.cloudflare.com/client/v4/accounts/${input.accountId}/stream?direct_user=true`,
        )
        expect(init?.method).toBe("POST")
        expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${input.apiToken}`)
        expect(new Headers(init?.headers).get("Upload-Length")).toBe(input.byteSize.toString())
        expect(new Headers(init?.headers).get("Upload-Metadata")).toBe(streamUploadMetadata(input))
        const json = yield* encodeJson(result)
        expect(json).not.toContain(input.apiToken)
        expect(init?.signal).toBeInstanceOf(AbortSignal)
        expect(init?.signal?.aborted).toBeFalse()
      }),
    httpClient,
  )

  effectTest(
    "rejects provider errors and untrusted upload locations",
    () =>
      Effect.gen(function* () {
        const providerFailure = yield* Effect.exit(
          create({
            ...input,
            fetch: () => Promise.resolve(new Response(null, { status: 429 })),
          }),
        )
        const untrustedLocation = yield* Effect.exit(
          create({
            ...input,
            fetch: () =>
              Promise.resolve(
                new Response(null, {
                  status: 201,
                  headers: {
                    Location: "https://example.com/upload",
                    "stream-media-id": "stream-id",
                  },
                }),
              ),
          }),
        )

        expect(Exit.isFailure(providerFailure)).toBeTrue()
        expect(Exit.isFailure(untrustedLocation)).toBeTrue()
      }),
    httpClient,
  )

  test("recognizes a missing Stream video", () => {
    expect(isStreamNotFoundError(Object.assign(new Error("gone"), { statusCode: 404 }))).toBeTrue()
    expect(
      isStreamNotFoundError(Object.assign(new Error("gone"), { name: "NotFoundError" })),
    ).toBeTrue()
    expect(isStreamNotFoundError(Object.assign(new Error("busy"), { statusCode: 500 }))).toBeFalse()
    expect(isStreamNotFoundError("NotFoundError")).toBeFalse()
    expect(isStreamNotFoundError(null)).toBeFalse()
  })
})
