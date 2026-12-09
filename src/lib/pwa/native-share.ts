import { Effect, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"

export function canShareNatively() {
  return typeof navigator !== "undefined" && typeof navigator.share === "function"
}

export async function shareNatively(data: ShareData) {
  try {
    await navigator.share(data)
    return "shared" as const
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return "cancelled" as const
    throw error
  }
}

class SharedImageError extends Schema.TaggedError<
  SharedImageError,
  { readonly brand: unique symbol }
>()("SharedImageError", { message: Schema.String }) {}

const MAX_SHARED_IMAGE_BYTES = 15 * 1024 * 1024
const extensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
}

/** Downloads same-origin image media into a file the share sheet can take. */
export function sharedImageFile(src: string) {
  return Effect.gen(function* () {
    const url = new URL(src, globalThis.location.origin)
    if (url.origin !== globalThis.location.origin || !url.pathname.startsWith("/media/image/")) {
      return yield* SharedImageError.make({ message: "This image cannot be shared as a file." })
    }
    const notLoaded = SharedImageError.make({ message: "This image could not be loaded." })
    const response = yield* HttpClient.get(url).pipe(Effect.mapError(() => notLoaded))
    const mimeType = response.headers["content-type"]?.split(";")[0]
    const extension = mimeType ? extensions[mimeType] : undefined
    if (response.status < 200 || response.status >= 300 || !mimeType || !extension)
      return yield* notLoaded
    // Stream reads are sequential so the byte limit also bounds memory use.
    let size = 0
    const chunks = yield* response.stream.pipe(
      Stream.mapError(() => notLoaded),
      Stream.mapEffect((chunk) => {
        size += chunk.byteLength
        return size > MAX_SHARED_IMAGE_BYTES
          ? Effect.fail(
              SharedImageError.make({
                message: "This image is too large to share. Copy the post link instead.",
              }),
            )
          : Effect.succeed(new Uint8Array(chunk))
      }),
      Stream.runCollect,
    )
    const file = new File(chunks, `pistonpost-image.${extension}`, { type: mimeType })
    if (!("canShare" in navigator) || !navigator.canShare({ files: [file] }))
      return yield* SharedImageError.make({
        message: "This browser cannot share this image. Copy the post link instead.",
      })
    return file
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }))
}

export function prepareSharedImage(src: string, signal: AbortSignal) {
  return Effect.runPromise(sharedImageFile(src).pipe(Effect.provide(FetchHttpClient.layer)), {
    signal,
  })
}
