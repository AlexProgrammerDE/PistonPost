import { Effect, Schema } from "effect"

import { mediaImageUrl } from "@/lib/media-image"
import { prepareImageForUpload } from "@/lib/uploads/image-preparation"
import { cancelAvatarUpload, createAvatarUploadIntent, deleteManagedAvatar } from "@/server/avatar"

import { uploadImage } from "./image-upload-client"

/** The server did not accept an avatar change. */
export class AvatarRequestError extends Schema.TaggedError<
  AvatarRequestError,
  { readonly brand: unique symbol }
>()("AvatarRequestError", { cause: Schema.Unknown }) {}

function request<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => AvatarRequestError.make({ cause }) })
}

// Better Auth UI otherwise square-crops and re-encodes before our shared image pipeline runs.
export function preserveAvatarSource(file: File) {
  return Promise.resolve(file)
}

/** Cleans the image, uploads it as the account's avatar, and gives the avatar URL. */
export const uploadManagedAvatar = Effect.fn("Avatar.upload")(function* (file: File) {
  const prepared = yield* prepareImageForUpload(file)
  const intent = yield* request(() =>
    createAvatarUploadIntent({
      data: {
        filename: prepared.metadata.filename,
        mimeType: prepared.metadata.mimeType,
        byteSize: prepared.file.size,
      },
    }),
  )
  yield* uploadImage(intent.uploadUrl, prepared.file, prepared.metadata, () => undefined).pipe(
    // A failed upload releases its slot. The upload failure is what the person sees.
    Effect.tapError(() =>
      request(() => cancelAvatarUpload({ data: { id: intent.assetId } })).pipe(
        Effect.catch(() => Effect.logDebug("Could not cancel avatar upload")),
      ),
    ),
  )
  return mediaImageUrl(intent.assetId, "avatar")
})

/** Removes the account's managed avatar. */
export const removeManagedAvatar = request(() => deleteManagedAvatar({ data: {} })).pipe(
  Effect.asVoid,
)
