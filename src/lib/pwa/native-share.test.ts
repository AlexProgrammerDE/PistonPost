import { afterAll, afterEach, describe, expect, it, mock } from "bun:test"

import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"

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
  Effect.runPromise(sharedImageFile(src).pipe(Effect.provideService(HttpClient.HttpClient, client)))
const failure = (src: string) =>
  prepareSharedImage(src)
    .then(() => null)
    .catch((error: unknown) => error)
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
  it("treats cancellation quietly and preserves other platform errors", async () => {
    const data = { url: "https://pistonpost.test/post/example" }
    expect(await Effect.runPromise(shareNatively(data))).toBe("shared")
    expect(share).toHaveBeenLastCalledWith(data)
    share.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"))
    expect(await Effect.runPromise(shareNatively(data))).toBe("cancelled")
    const denied = new DOMException("Not allowed", "NotAllowedError")
    share.mockRejectedValueOnce(denied)
    const shareFailure = await shareNatively(data).pipe(Effect.flip, Effect.runPromise)
    expect(shareFailure.cause).toBe(denied)
  })

  it("prepares only same-origin image media and leaves opening the share sheet to a later gesture", async () => {
    respond.mockReturnValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
    )
    expect(prepareSharedImage("https://elsewhere.test/image.png")).rejects.toBeInstanceOf(Error)
    expect(prepareSharedImage("/api/auth/get-session")).rejects.toBeInstanceOf(Error)
    expect(respond).not.toHaveBeenCalled()
    const file = await prepareSharedImage("/media/image/example")
    expect(respond.mock.calls[0]?.[0].href).toBe("https://pistonpost.test/media/image/example")
    expect(file.type).toBe("image/png")
    expect(file.size).toBe(3)
    expect(canShare).toHaveBeenCalledWith({ files: [file] })
    expect(share).not.toHaveBeenCalled()
  })

  it("rejects unsupported response types and bounds downloaded file bytes", async () => {
    respond.mockReturnValueOnce(
      new Response("<html>", { headers: { "content-type": "text/html" } }),
    )
    expect(String(await failure("/media/image/example"))).toContain(
      "This image could not be loaded.",
    )
    respond.mockReturnValueOnce(
      new Response(new Uint8Array(15 * 1024 * 1024 + 1), {
        headers: { "content-type": "image/png" },
      }),
    )
    expect(String(await failure("/media/image/example"))).toContain(
      "This image is too large to share. Copy the post link instead.",
    )
    expect(canShare).not.toHaveBeenCalled()
  })
})
