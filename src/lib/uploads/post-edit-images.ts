import { Effect, Schema } from "effect"

import { createImageUploadIntents } from "@/server/composer"

import { IMAGE_UPLOAD_MIME_TYPES, createImageUploadBatches } from "./image-upload-policy"
import { uploadImage } from "./upload-client"

export type EditablePostImage = {
  clientId: string
  id: string | null
  filename: string
  altText: string
  previewUrl: string
  file: File | null
}

/** The edited images could not be saved. `cause` holds the original failure. */
export class PostEditImagesError extends Schema.TaggedError<
  PostEditImagesError,
  { readonly brand: unique symbol }
>()("PostEditImagesError", { cause: Schema.Unknown }) {}

const imageMimeSchema = Schema.Literals(IMAGE_UPLOAD_MIME_TYPES)

/**
 * Uploads the new images of an edited post in order and gives the post's image list. Images that
 * are already uploaded keep their ids.
 */
export const uploadPostEditImages = Effect.fn("PostEdit.uploadImages")(function* (
  postId: string,
  images: EditablePostImage[],
  callbacks: {
    onReady: (clientId: string, id: string) => void
    onProgress: (filename: string, progress: number) => void
  },
) {
  const ready = new Map(images.flatMap((image) => (image.id ? [[image.clientId, image.id]] : [])))
  const pending = images.filter(
    (image): image is EditablePostImage & { file: File } =>
      image.id === null && image.file !== null,
  )
  for (const batch of createImageUploadBatches(pending)) {
    const files: {
      filename: string
      mimeType: typeof imageMimeSchema.Type
      byteSize: number
      altText: string
    }[] = []
    for (const image of batch) {
      const mimeType = yield* Schema.decodeUnknownEffect(imageMimeSchema)(image.file.type).pipe(
        Effect.mapError((cause) => PostEditImagesError.make({ cause })),
      )
      files.push({
        filename: image.filename,
        mimeType,
        byteSize: image.file.size,
        altText: image.altText,
      })
    }
    // Issue slots close to use and upload in order to bound memory and D1 writes.
    const intents = yield* Effect.tryPromise({
      try: () => createImageUploadIntents({ data: { postId, editing: true, files } }),
      catch: (cause) => PostEditImagesError.make({ cause }),
    })
    for (const [index, image] of batch.entries()) {
      const intent = intents[index]
      if (!intent) {
        return yield* PostEditImagesError.make({ cause: "The image upload could not be started." })
      }
      yield* uploadImage(
        intent.uploadUrl,
        image.file,
        { filename: image.filename, mimeType: image.file.type },
        (progress) => {
          callbacks.onProgress(image.filename, progress)
        },
      )
      ready.set(image.clientId, intent.assetId)
      callbacks.onReady(image.clientId, intent.assetId)
    }
  }
  const saved = []
  for (const image of images) {
    const id = ready.get(image.clientId)
    if (!id) return yield* PostEditImagesError.make({ cause: "Choose at least one ready image." })
    saved.push({ id, altText: image.altText })
  }
  return saved
})
