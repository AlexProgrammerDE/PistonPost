import { afterAll, afterEach, describe, expect, mock } from "bun:test"

import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"

import { effectTest } from "@/tests/effect-test"

import { sharedImageFile, shareNatively } from "./native-share"

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
const share = mock((_data: ShareData) => Promise.resolve())
const canShare = mock((_data: ShareData) => true)
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { share, canShare } })
Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: { origin: "https://pistonpost.test" },
})
const respond = mock((_url: URL) => new Response(null, { status: 404 }))
const client = HttpClient.make((request, url) =>
  Effect.sync(() => HttpClientResponse.fromWeb(request, respond(url))),
)
const prepareSharedImage = (src: string) =>
  sharedImageFile(src).pipe(Effect.provideService(HttpClient.HttpClient, client))
const failure = (src: string) => prepareSharedImage(src).pipe(Effect.flip)
afterEach(() => {
  respond.mockReset()
  share.mockClear()
  canShare.mockClear()
})
afterAll(() => {
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator)
  else Reflect.deleteProperty(globalThis, "navigator")
  if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation)
  else Reflect.deleteProperty(globalThis, "location")
})

describe("native sharing", () => {
  effectTest("treats cancellation quietly and preserves other platform errors", () =>
    Effect.gen(function* () {
      const data = { url: "https://pistonpost.test/post/example" }
      const shared = yield* shareNatively(data)
      expect(shared).toBe("shared")
      expect(share).toHaveBeenLastCalledWith(data)
      share.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"))
      const cancelled = yield* shareNatively(data)
      expect(cancelled).toBe("cancelled")
      const denied = new DOMException("Not allowed", "NotAllowedError")
      share.mockRejectedValueOnce(denied)
      const shareFailure = yield* shareNatively(data).pipe(Effect.flip)
      expect(shareFailure.cause).toBe(denied)
    }),
  )

  effectTest(
    "prepares only same-origin image media and leaves opening the share sheet to a later gesture",
    () =>
      Effect.gen(function* () {
        respond.mockReturnValueOnce(
          new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
        )
        const otherOrigin = yield* failure("https://elsewhere.test/image.png")
        const notMedia = yield* failure("/api/auth/get-session")
        expect(otherOrigin).toBeInstanceOf(Error)
        expect(notMedia).toBeInstanceOf(Error)
        expect(respond).not.toHaveBeenCalled()
        const file = yield* prepareSharedImage("/media/image/example")
        expect(respond.mock.calls[0]?.[0].href).toBe("https://pistonpost.test/media/image/example")
        expect(file.type).toBe("image/png")
        expect(file.size).toBe(3)
        expect(canShare).toHaveBeenCalledWith({ files: [file] })
        expect(share).not.toHaveBeenCalled()
      }),
  )

  effectTest("rejects unsupported response types and bounds downloaded file bytes", () =>
    Effect.gen(function* () {
      respond.mockReturnValueOnce(
        new Response("<html>", { headers: { "content-type": "text/html" } }),
      )
      const unsupported = yield* failure("/media/image/example")
      expect(String(unsupported)).toContain("This image could not be loaded.")
      respond.mockReturnValueOnce(
        new Response(new Uint8Array(15 * 1024 * 1024 + 1), {
          headers: { "content-type": "image/png" },
        }),
      )
      const tooLarge = yield* failure("/media/image/example")
      expect(String(tooLarge)).toContain(
        "This image is too large to share. Copy the post link instead.",
      )
      expect(canShare).not.toHaveBeenCalled()
    }),
  )
})
