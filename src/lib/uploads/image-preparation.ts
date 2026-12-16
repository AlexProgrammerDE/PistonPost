import { Effect, Schema, Semaphore } from "effect"

import { randomUuid } from "@/lib/server-uuid"

import {
  ImageReadError,
  normalizeImageUploadMetadata,
  type ImageUploadMetadata,
} from "./image-file-normalization"
import type {
  ImagePreparationWorkerResponse,
  PrepareImageRequest,
} from "./image-preparation.worker"
import {
  MAX_IMAGE_UPLOAD_BYTES,
  isImageUploadMimeType,
  type ImageUploadMimeType,
} from "./image-upload-policy"

const IMAGE_PREPARATION_TIMEOUT = "90 seconds"

export type PreparedImageUpload = {
  file: File
  metadata: ImageUploadMetadata & { mimeType: ImageUploadMimeType }
}

/** The image could not be prepared. The message tells the author what to do. */
export class ImagePreparationError extends Schema.TaggedError<
  ImagePreparationError,
  { readonly brand: unique symbol }
>()("ImagePreparationError", { message: Schema.String }) {}

function preparationFailed(message: string) {
  return ImagePreparationError.make({ message })
}

type PendingPreparation = (
  response: Effect.Effect<ImagePreparationWorkerResponse, ImagePreparationError>,
) => void

let imagePreparationWorker: Worker | null = null
const pendingPreparations = new Map<string, PendingPreparation>()
// Preparation runs one image at a time to cap peak memory.
let preparationQueue: Semaphore.Semaphore | undefined

function discardWorker(worker: Worker, error: ImagePreparationError) {
  worker.terminate()
  if (imagePreparationWorker === worker) imagePreparationWorker = null
  const failed = Effect.fail(error)
  for (const resume of pendingPreparations.values()) resume(failed)
  pendingPreparations.clear()
}

function getImagePreparationWorker() {
  if (imagePreparationWorker) return imagePreparationWorker

  const worker = new Worker(new URL("image-preparation.worker.ts", import.meta.url), {
    type: "module",
    name: "pistonpost-image-preparation",
  })
  worker.addEventListener("message", (event: MessageEvent<ImagePreparationWorkerResponse>) => {
    const resume = pendingPreparations.get(event.data.id)
    if (!resume) return
    pendingPreparations.delete(event.data.id)
    resume(Effect.succeed(event.data))
  })
  worker.addEventListener("error", () => {
    discardWorker(worker, preparationFailed("The image cleaner stopped unexpectedly. Try again."))
  })
  imagePreparationWorker = worker
  return worker
}

/** Sends the bytes to the image cleaner worker and waits for its answer. */
const runPreparation = Effect.fn("ImagePreparation.run")(function* (
  bytes: ArrayBuffer,
  mimeType: ImageUploadMimeType,
) {
  const id = yield* randomUuid
  const worker = getImagePreparationWorker()
  return yield* Effect.callback<ImagePreparationWorkerResponse, ImagePreparationError>((resume) => {
    pendingPreparations.set(id, resume)
    const request: PrepareImageRequest = { type: "prepare", id, bytes, mimeType }
    worker.postMessage(request, [bytes])
    return Effect.sync(() => {
      pendingPreparations.delete(id)
    })
  }).pipe(
    Effect.timeoutOrElse({
      duration: IMAGE_PREPARATION_TIMEOUT,
      orElse: () => {
        // The worker is still busy with this image, so later images would queue behind it.
        const error = preparationFailed("Cleaning this image took too long. Try a smaller file.")
        return Effect.sync(() => {
          discardWorker(worker, error)
        }).pipe(Effect.andThen(Effect.fail(error)))
      },
    }),
  )
})

/**
 * Cleans an image in a worker and checks the result. Expected problems fail with
 * ImagePreparationError, whose message tells the author what to do. A file the browser cannot read
 * fails with ImageReadError.
 */
export const prepareImageForUpload = Effect.fn("ImagePreparation.prepare")(function* (file: File) {
  if (file.size === 0 || file.size > MAX_IMAGE_UPLOAD_BYTES) {
    return yield* preparationFailed("The image must be no larger than 15 MB.")
  }

  const sourceMetadata = yield* normalizeImageUploadMetadata(file)
  const sourceMimeType = sourceMetadata.mimeType
  if (!isImageUploadMimeType(sourceMimeType)) {
    return yield* preparationFailed("Choose a JPEG, PNG, GIF, WebP, or AVIF image.")
  }

  if (!preparationQueue) {
    const queue = yield* Semaphore.make(1)
    preparationQueue ??= queue
  }
  const response = yield* preparationQueue.withPermit(
    Effect.tryPromise({
      try: () => file.arrayBuffer(),
      catch: (cause) => ImageReadError.make({ cause }),
    }).pipe(Effect.flatMap((bytes) => runPreparation(bytes, sourceMimeType))),
  )
  if (response.type === "failed") {
    return yield* preparationFailed(
      response.message || "This image could not be cleaned safely. Try exporting it again.",
    )
  }

  const preparedFile = new File([response.bytes], file.name, {
    type: response.mimeType,
    lastModified: file.lastModified,
  })
  if (preparedFile.size === 0 || preparedFile.size > MAX_IMAGE_UPLOAD_BYTES) {
    return yield* preparationFailed("The cleaned image is still larger than 15 MB.")
  }

  const metadata = yield* normalizeImageUploadMetadata(preparedFile)
  if (!isImageUploadMimeType(metadata.mimeType)) {
    return yield* preparationFailed("The cleaned image has an unsupported format.")
  }

  return {
    file: preparedFile,
    metadata: { ...metadata, mimeType: metadata.mimeType },
  } satisfies PreparedImageUpload
})
