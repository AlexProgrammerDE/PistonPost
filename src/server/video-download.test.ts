import { describe, expect, test } from "bun:test"

import { Effect, Result } from "effect"
import { FetchHttpClient } from "effect/http"

import { effectTest } from "@/tests/effect-test"
import { type TestFetch, withFetch } from "@/tests/fetch-layer"
import { failedRequest } from "@/tests/run-test-effect"

import {
  readyVideoDownloadUrl,
  refreshVideoDownload,
  signVideoDownloadUrl,
  synchronizeVideoDownload,
} from "./video-download"

const downloadUrl = "https://customer-example.cloudflarestream.com/video-one/downloads/default.mp4"

describe("Stream video downloads", () => {
  effectTest("generates an MP4 when a ready video has no download", () =>
    Effect.gen(function* () {
      let generated = 0
      const metadata = yield* synchronizeVideoDownload(
        {
          generate: () => {
            generated += 1
            return Promise.resolve({
              default: { status: "ready", percentComplete: 100, url: downloadUrl },
            })
          },
          get: () => Promise.resolve({}),
        },
        {},
      )

      expect(generated).toBe(1)
      expect(readyVideoDownloadUrl(metadata)).toBe(downloadUrl)
    }),
  )

  effectTest("polls an in-progress download without generating it again", () =>
    Effect.gen(function* () {
      let generated = 0
      let retrieved = 0
      const metadata = yield* synchronizeVideoDownload(
        {
          generate: () => {
            generated += 1
            return Promise.resolve({})
          },
          get: () => {
            retrieved += 1
            return Promise.resolve({
              default: { status: "ready", percentComplete: 100, url: downloadUrl },
            })
          },
        },
        { streamDownloadStatus: "inprogress" },
      )

      expect(generated).toBe(0)
      expect(retrieved).toBe(1)
      expect(readyVideoDownloadUrl(metadata)).toBe(downloadUrl)
    }),
  )

  effectTest("refreshes provider state without creating a download from a read path", () =>
    Effect.gen(function* () {
      let retrieved = 0
      const metadata = yield* refreshVideoDownload(
        {
          generate: () => failedRequest(new Error("generate should not be called")),
          get: () => {
            retrieved += 1
            return Promise.resolve({
              default: { status: "inprogress", percentComplete: 75, url: downloadUrl },
            })
          },
        },
        {},
      )

      expect(retrieved).toBe(1)
      expect(metadata["streamDownloadStatus"]).toBe("inprogress")
      expect(readyVideoDownloadUrl(metadata)).toBeNull()
    }),
  )

  test("does not redirect to an untrusted provider URL", () => {
    expect(
      readyVideoDownloadUrl({
        streamDownloadStatus: "ready",
        streamDownloadUrl: "https://example.com/video.mp4",
      }),
    ).toBeNull()
  })
})

type FetchCall = { url: string; init: RequestInit | undefined }

/** Sends the program's HTTP requests to a test fetch function. It needs `FetchHttpClient.layer`. */
const httpClient = { layer: FetchHttpClient.layer }

function stubFetch(response: () => Response) {
  const calls: FetchCall[] = []
  const fetch = (input: URL | RequestInfo, init?: RequestInit) => {
    calls.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      init,
    })
    return Promise.resolve(response())
  }
  return { calls, fetch }
}

function sign({
  requireSignedURLs,
  fetch,
  accountId = "account/one",
}: {
  requireSignedURLs: boolean
  fetch: TestFetch
  accountId?: string | null
}) {
  return signVideoDownloadUrl({
    downloadUrl,
    streamUid: "video-one",
    details: () => Promise.resolve({ requireSignedURLs }),
    credentials: Effect.succeed({ accountId, apiToken: "api-token" }),
  }).pipe(Effect.result, withFetch(fetch))
}

describe("signed video downloads", () => {
  effectTest(
    "keeps the stored URL when the video does not require signed URLs",
    () =>
      Effect.gen(function* () {
        const stub = stubFetch(() => Response.json({}))
        const result = yield* sign({ requireSignedURLs: false, fetch: stub.fetch })

        expect(Result.isSuccess(result) && result.success).toBe(downloadUrl)
        expect(stub.calls).toHaveLength(0)
      }),
    httpClient,
  )

  effectTest(
    "requests a downloadable token and puts it in place of the video ID",
    () =>
      Effect.gen(function* () {
        const stub = stubFetch(() =>
          Response.json({
            success: true,
            errors: [],
            messages: [],
            result: { token: "signed.jwt" },
          }),
        )
        const result = yield* sign({ requireSignedURLs: true, fetch: stub.fetch })

        expect(Result.isSuccess(result) && result.success).toBe(
          "https://customer-example.cloudflarestream.com/signed.jwt/downloads/default.mp4",
        )
        expect(stub.calls).toHaveLength(1)
        const [call] = stub.calls
        expect(call?.url).toBe(
          "https://api.cloudflare.com/client/v4/accounts/account%2Fone/stream/video-one/token",
        )
        expect(call?.init?.method).toBe("POST")
        expect(new Headers(call?.init?.headers).get("Authorization")).toBe("Bearer api-token")
        expect(call?.init?.body).toBe('{"downloadable":true}')
      }),
    httpClient,
  )

  effectTest(
    "fails with the status when Stream rejects the token request",
    () =>
      Effect.gen(function* () {
        const stub = stubFetch(() => Response.json({ success: false }, { status: 403 }))
        const result = yield* sign({ requireSignedURLs: true, fetch: stub.fetch })

        expect(Result.isFailure(result) && result.failure.operation).toBe("token")
        expect(Result.isFailure(result) && result.failure.status).toBe(403)
      }),
    httpClient,
  )

  effectTest(
    "fails when Stream returns a body without a token",
    () =>
      Effect.gen(function* () {
        const stub = stubFetch(() => Response.json({ success: true, result: {} }))
        const result = yield* sign({ requireSignedURLs: true, fetch: stub.fetch })

        expect(Result.isFailure(result) && result.failure.operation).toBe("validate")
      }),
    httpClient,
  )

  effectTest(
    "fails when the network request fails",
    () =>
      Effect.gen(function* () {
        const result = yield* sign({
          requireSignedURLs: true,
          fetch: () => failedRequest(new TypeError("network down")),
        })

        expect(Result.isFailure(result) && result.failure.operation).toBe("token")
        expect(Result.isFailure(result) && result.failure.status).toBeNull()
      }),
    httpClient,
  )

  effectTest(
    "fails without calling Stream when the API credentials are missing",
    () =>
      Effect.gen(function* () {
        const stub = stubFetch(() => Response.json({}))
        const result = yield* sign({ requireSignedURLs: true, fetch: stub.fetch, accountId: null })

        expect(Result.isFailure(result) && result.failure.operation).toBe("configure")
        expect(stub.calls).toHaveLength(0)
      }),
    httpClient,
  )
})
