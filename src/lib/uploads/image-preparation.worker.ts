/// <reference lib="webworker" />

import { Effect, Schema } from "effect"

import { runEffectBoundary } from "../effect-boundary"
import {
  imagePreparationStrategy,
  imageTranscodePlan,
  shouldUseImageTranscode,
} from "./image-preparation-policy"
import initImageSanitizer, {
  sanitize_image,
} from "./image-sanitizer-wasm/pistonpost_image_sanitizer"
import type { ImageUploadMimeType } from "./image-upload-policy"
import { readJpegDimensions } from "./jpeg-inspection"

export type PrepareImageRequest = {
  type: "prepare"
  id: string
  bytes: ArrayBuffer
  mimeType: ImageUploadMimeType
}

type PrepareImageSuccess = {
  type: "prepared"
  id: string
  bytes: ArrayBuffer
  mimeType: ImageUploadMimeType
}

type PrepareImageFailure = {
  type: "failed"
  id: string
  message: string
}

// This module is bundled only as a dedicated worker. The project-wide DOM lib otherwise types
// `globalThis` as Window, so narrow the environment at this explicit worker boundary.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const workerScope = globalThis as unknown as DedicatedWorkerGlobalScope
const sanitizerReady = initImageSanitizer()

/** A preparation step failed. The message goes back to the page. */
class PreparationError extends Schema.TaggedError<
  PreparationError,
  { readonly brand: unique symbol }
>()("PreparationError", { message: Schema.String }) {}

function failed(message: string) {
  return PreparationError.make({ message })
}

function exactArrayBuffer(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

const conversionFailed = () => failed("The image could not be converted.")

const transcodeToWebp = Effect.fn("ImageWorker.transcodeToWebp")(function* (
  bytes: Uint8Array,
  sourceMimeType: ImageUploadMimeType,
  sourceByteSize: number,
) {
  if (sourceMimeType !== "image/jpeg" && sourceMimeType !== "image/avif") return null

  const blob = new Blob([exactArrayBuffer(bytes)], { type: sourceMimeType })
  // Bake EXIF orientation into the pixels. The WebP output has no metadata to carry it.
  const bitmap = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => createImageBitmap(blob, { imageOrientation: "from-image" }),
      catch: conversionFailed,
    }),
    (opened) =>
      Effect.sync(() => {
        opened.close()
      }),
  )
  const plan = imageTranscodePlan({
    mimeType: sourceMimeType,
    byteSize: sourceByteSize,
    width: bitmap.width,
    height: bitmap.height,
  })
  if (!plan) return null

  const canvas = new OffscreenCanvas(plan.width, plan.height)
  const context = canvas.getContext("2d", { alpha: true })
  if (!context) return yield* failed("Canvas rendering is unavailable.")
  context.drawImage(bitmap, 0, 0, plan.width, plan.height)
  const output = yield* Effect.tryPromise({
    try: () => canvas.convertToBlob({ type: "image/webp", quality: 0.88 }),
    catch: conversionFailed,
  })

  if (
    !shouldUseImageTranscode({
      sourceByteSize: bytes.byteLength,
      transcodedByteSize: output.size,
      required: plan.required,
    })
  ) {
    return null
  }

  const converted = yield* Effect.tryPromise({
    try: () => output.arrayBuffer(),
    catch: conversionFailed,
  })
  return new Uint8Array(converted)
}, Effect.scoped)

/** Converts to WebP when that helps. A failed conversion gives null. */
function tryTranscodeToWebp(
  bytes: Uint8Array,
  sourceMimeType: ImageUploadMimeType,
  sourceByteSize: number,
) {
  return transcodeToWebp(bytes, sourceMimeType, sourceByteSize).pipe(
    Effect.catchDefect(() => Effect.succeed(null)),
    Effect.orElseSucceed(() => null),
  )
}

const prepareImage = Effect.fn("ImageWorker.prepare")(function* (request: PrepareImageRequest) {
  const input = new Uint8Array(request.bytes)
  const strategy = imagePreparationStrategy(
    request.mimeType,
    request.mimeType === "image/jpeg" ? readJpegDimensions(input) : null,
  )

  if (strategy === "too-large") {
    return yield* failed("The image must be no larger than 80 megapixels.")
  }
  if (strategy === "transcode") {
    const transcoded = yield* tryTranscodeToWebp(input, request.mimeType, request.bytes.byteLength)
    if (!transcoded) {
      return yield* failed(
        request.mimeType === "image/avif"
          ? "This browser could not convert the AVIF image."
          : "This browser could not convert the large JPEG image.",
      )
    }
    return {
      type: "prepared",
      id: request.id,
      bytes: exactArrayBuffer(transcoded),
      mimeType: "image/webp",
    } satisfies PrepareImageSuccess
  }

  yield* Effect.tryPromise({
    try: () => sanitizerReady,
    catch: () => failed("Image preparation failed."),
  })
  const sanitized = yield* Effect.try({
    try: () => sanitize_image(input, request.mimeType),
    catch: (error) => failed(error instanceof Error ? error.message : "Image preparation failed."),
  })
  const transcoded = yield* tryTranscodeToWebp(
    sanitized,
    request.mimeType,
    request.bytes.byteLength,
  )
  const output = transcoded ?? sanitized

  return {
    type: "prepared",
    id: request.id,
    bytes: exactArrayBuffer(output),
    mimeType: transcoded ? "image/webp" : request.mimeType,
  } satisfies PrepareImageSuccess
})

/** Prepares one image and posts the result or the failure back to the page. */
const respond = (request: PrepareImageRequest) =>
  prepareImage(request).pipe(
    Effect.catchDefect(() => Effect.fail(failed("Image preparation failed."))),
    Effect.match({
      onSuccess: (response) => response,
      onFailure: ({ message }): PrepareImageFailure => ({
        type: "failed",
        id: request.id,
        message,
      }),
    }),
    Effect.flatMap((response) =>
      Effect.try({
        try: () => {
          workerScope.postMessage(response, response.type === "prepared" ? [response.bytes] : [])
        },
        catch: () => failed("Image worker could not respond"),
      }),
    ),
  )

// The receiving page may have closed before the worker could post its response.
workerScope.addEventListener("message", (event: MessageEvent<PrepareImageRequest>) => {
  void runEffectBoundary(
    respond(event.data).pipe(
      Effect.catchTag("PreparationError", ({ message }) => Effect.logDebug(message)),
    ),
  )
})

export type ImagePreparationWorkerResponse = PrepareImageSuccess | PrepareImageFailure
