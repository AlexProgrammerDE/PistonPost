import { createFileRoute } from "@tanstack/react-router"
import { and, eq, ne } from "drizzle-orm"
import { Clock, Effect, Result, Schema } from "effect"

import { createD1Database } from "@/db/d1-database"
import * as schema from "@/db/schema"
import { mediaImageUrl } from "@/lib/media-image"
import { randomUuid } from "@/lib/server-uuid"
import { inspectGif, isGifAnimationWithinPixelLimit } from "@/lib/uploads/gif-inspection"
import { createImagePlaceholder } from "@/lib/uploads/image-placeholder.server"
import { isSanitizedImage } from "@/lib/uploads/image-sanitizer.server"
import {
  MAX_IMAGE_UPLOAD_BYTES,
  imageFilenameMatchesMime,
  isImageUploadMimeType,
  isWithinImagePixelLimit,
} from "@/lib/uploads/image-upload-policy"
import type { AppRequestContext } from "@/server"
import { createRequestAuthEffect } from "@/server/auth"
import {
  finalizeImageUploadStatements,
  reserveImageUploadKeyStatement,
} from "@/server/image-upload-statements"
import { mediaCleanupJob } from "@/server/jobs"
import { bindingOperation } from "@/server/operation"
import { routeHandler } from "@/server/request-effect"

const usedUploadMessage =
  "This upload expired or was already used. Remove the image and add it again."

function jsonError(message: string, status: number) {
  return Response.json(
    { error: { message } },
    { status, headers: { "Cache-Control": "private, no-store" } },
  )
}

class ImageUploadRejected extends Schema.TaggedError<
  ImageUploadRejected,
  { readonly brand: unique symbol }
>()("ImageUploadRejected", { reason: Schema.String }) {}

function rejectUpload(reason: string) {
  return Effect.fail(ImageUploadRejected.make({ reason }))
}

const uploadImage = Effect.fn("Route.uploadImage")(function* ({
  request,
  context,
  params,
}: {
  request: Request
  context: AppRequestContext
  params: { mediaId: string }
}) {
  const mediaId = Schema.decodeResult(Schema.String.check(Schema.isUUID()), {
    errors: "all",
  })(params.mediaId)
  if (!Result.isSuccess(mediaId)) return jsonError(usedUploadMessage, 400)

  const expectedOrigin = new URL(context.runtime.config.PUBLIC_APP_URL).origin
  if (request.headers.get("origin") !== expectedOrigin)
    return jsonError("This upload came from another site. Reload PistonPost and try again.", 403)

  const length = Number(request.headers.get("content-length"))
  if (!Number.isSafeInteger(length) || length < 1 || length > MAX_IMAGE_UPLOAD_BYTES) {
    return jsonError("The image must be no larger than 15 MB.", 413)
  }

  const auth = yield* createRequestAuthEffect(context)
  const session = yield* bindingOperation("image-upload.session", () =>
    auth.api.getSession({ headers: request.headers }),
  )
  if (!session) return jsonError("Sign in again to upload images.", 401)
  const rateLimit = yield* bindingOperation("image-upload.rate-limit", () =>
    context.env.IMAGE_UPLOAD_RATE_LIMITER.limit({ key: `image-bytes:${session.user.id}` }),
  )
  if (!rateLimit.success) {
    return jsonError("Too many uploads were started at once. Wait a minute and try again.", 429)
  }

  const database = createD1Database(context.env.DB)
  const asset = yield* bindingOperation("image-upload.asset", () =>
    database
      .select({
        id: schema.mediaAssets.id,
        kind: schema.mediaAssets.kind,
        status: schema.mediaAssets.status,
        originalFilename: schema.mediaAssets.originalFilename,
        mimeType: schema.mediaAssets.mimeType,
        byteSize: schema.mediaAssets.byteSize,
        providerMetadata: schema.mediaAssets.providerMetadata,
      })
      .from(schema.mediaAssets)
      .where(
        and(
          eq(schema.mediaAssets.id, mediaId.success),
          eq(schema.mediaAssets.ownerId, session.user.id),
        ),
      )
      .get(),
  )
  if (!asset) return jsonError(usedUploadMessage, 404)
  if (asset.kind !== "image" && asset.kind !== "avatar") {
    return jsonError(usedUploadMessage, 404)
  }
  if (asset.status === "ready") return Response.json({ assetId: asset.id, status: "ready" })
  if (asset.status !== "pending") return jsonError(usedUploadMessage, 409)
  const expiresAt = asset.providerMetadata["expiresAt"]
  const now = yield* Clock.currentTimeMillis
  if (typeof expiresAt !== "number" || expiresAt < now) {
    return jsonError(usedUploadMessage, 410)
  }
  if (request.headers.get("content-type")?.split(";", 1)[0] !== asset.mimeType) {
    return jsonError(
      "This file changed after it was chosen. Remove the image and add it again.",
      400,
    )
  }

  const markFailed = bindingOperation("image-upload.mark-failed", () =>
    database
      .update(schema.mediaAssets)
      .set({ status: "failed" })
      .where(and(eq(schema.mediaAssets.id, asset.id), eq(schema.mediaAssets.status, "pending"))),
  )

  const body = yield* bindingOperation("image-upload.body", () => request.arrayBuffer())

  // The upload settles once its body has arrived, even when the client goes away.
  return yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (body.byteLength !== length || body.byteLength !== asset.byteSize) {
        yield* markFailed
        return jsonError(
          "This file changed after it was chosen. Remove the image and add it again.",
          400,
        )
      }

      let objectKey: string | null = null
      return yield* Effect.gen(function* () {
        const info = yield* bindingOperation("image-upload.info", () =>
          context.env.IMAGES.info(new Blob([body]).stream()),
        )
        if (!isImageUploadMimeType(info.format))
          return yield* rejectUpload("Unsupported image format")
        if (!("width" in info) || !("height" in info)) {
          return yield* rejectUpload("Image dimensions missing")
        }
        if (!isWithinImagePixelLimit(info.format, info.width, info.height)) {
          return yield* rejectUpload("Image pixel limit exceeded")
        }
        if (info.format !== asset.mimeType) return yield* rejectUpload("Image MIME mismatch")
        if (!imageFilenameMatchesMime(asset.originalFilename, info.format))
          return yield* rejectUpload("Image extension mismatch")
        if (info.format === "image/gif") {
          const gif = inspectGif(new Uint8Array(body))
          if (!gif) return yield* rejectUpload("Invalid GIF structure")
          if (gif.width !== info.width || gif.height !== info.height) {
            return yield* rejectUpload("GIF dimensions mismatch")
          }
          if (!isGifAnimationWithinPixelLimit(gif)) {
            return yield* rejectUpload("GIF animation pixel limit exceeded")
          }
        }
        const format = info.format
        const sanitized = yield* bindingOperation("image-upload.sanitized", () =>
          isSanitizedImage(body, format),
        )
        if (!sanitized) return yield* rejectUpload("Image metadata was not sanitized")

        const digest = yield* bindingOperation("image-upload.digest", () =>
          crypto.subtle.digest("SHA-256", body),
        )
        const checksum = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("")
        const directory = asset.kind === "avatar" ? "avatars" : "images"
        const key = `users/${session.user.id}/${directory}/${asset.id}/${checksum}`
        const reserve = reserveImageUploadKeyStatement(asset.id, key)
        const reserved = yield* bindingOperation("image-upload.reserve", () =>
          database.$client
            .prepare(reserve.sql)
            .bind(...reserve.params)
            .run(),
        )
        // The upload was cancelled or finished elsewhere after it was read.
        if (reserved.meta.changes !== 1) return jsonError(usedUploadMessage, 409)
        objectKey = key
        yield* bindingOperation("image-upload.put", () =>
          context.env.MEDIA.put(key, body, {
            httpMetadata: { contentType: format },
            customMetadata: { checksum, owner: session.user.id },
          }),
        )

        // JPEG is opaque. Leave potentially transparent formats on the neutral canvas,
        // since image backgrounds remain visible after loading.
        const placeholderColor =
          asset.kind === "image" && format === "image/jpeg"
            ? yield* bindingOperation("image-upload.placeholder", () =>
                createImagePlaceholder(context.env.IMAGES, body),
              ).pipe(Effect.orElseSucceed(() => null))
            : null

        const finalized = {
          assetId: asset.id,
          r2Key: key,
          finalizeToken: yield* randomUuid,
          mimeType: format,
          byteSize: body.byteLength,
          width: info.width,
          height: info.height,
          checksum,
          providerMetadata: { ...asset.providerMetadata, placeholderColor },
        }

        let statements
        if (asset.kind === "avatar") {
          const profile = yield* bindingOperation("image-upload.profile", () =>
            database
              .select({ userId: schema.profiles.userId })
              .from(schema.profiles)
              .where(eq(schema.profiles.userId, session.user.id))
              .get(),
          )
          if (!profile) return yield* rejectUpload("Profile missing")
          statements = yield* finalizeImageUploadStatements(finalized, {
            kind: "avatar",
            userId: session.user.id,
            image: mediaImageUrl(asset.id, "avatar"),
            auditEventId: yield* randomUuid,
          })
        } else {
          const editing = typeof asset.providerMetadata["editPostId"] === "string"
          const postId = editing
            ? asset.providerMetadata["editPostId"]
            : asset.providerMetadata["postId"]
          const ordinal = asset.providerMetadata["ordinal"]
          if (typeof postId !== "string" || typeof ordinal !== "number") {
            return yield* rejectUpload("Image draft metadata missing")
          }
          const post = yield* bindingOperation("image-upload.post", () =>
            database
              .select({ postId: schema.posts.id, authorId: schema.posts.authorId })
              .from(schema.posts)
              .where(
                and(
                  eq(schema.posts.id, postId),
                  eq(schema.posts.type, "images"),
                  editing ? ne(schema.posts.status, "deleted") : eq(schema.posts.status, "draft"),
                ),
              )
              .get(),
          )
          if (
            !post ||
            (post.authorId !== session.user.id && !(editing && session.user.role === "admin"))
          )
            return yield* rejectUpload("Image draft missing")
          statements = yield* finalizeImageUploadStatements(
            finalized,
            editing
              ? { kind: "edit-image" }
              : { kind: "draft-image", postId: post.postId, ordinal },
          )
        }

        const batch = statements
        const results = yield* bindingOperation("image-upload.finalize", () =>
          database.$client.batch<{ mediaId: string }>(
            batch.map((statement) =>
              database.$client.prepare(statement.sql).bind(...statement.params),
            ),
          ),
        )
        if (results[0]?.meta.changes !== 1) {
          const current = yield* bindingOperation("image-upload.current", () =>
            database
              .select({ status: schema.mediaAssets.status, r2Key: schema.mediaAssets.r2Key })
              .from(schema.mediaAssets)
              .where(eq(schema.mediaAssets.id, asset.id))
              .get(),
          )
          // A parallel request with the same bytes owns this key and already finished.
          if (current?.status === "ready" && current.r2Key === key) {
            return Response.json(
              { assetId: asset.id, status: "ready", width: info.width, height: info.height },
              { headers: { "Cache-Control": "private, no-store" } },
            )
          }
          objectKey = null
          yield* bindingOperation("image-upload.delete", () => context.env.MEDIA.delete(key))
          return jsonError(usedUploadMessage, 409)
        }
        if (asset.kind === "avatar") {
          // The second avatar statement queues cleanup for the avatar this upload replaced.
          for (const { mediaId: replacedId } of results[1]?.results ?? []) {
            context.executionContext.waitUntil(context.env.JOBS.send(mediaCleanupJob(replacedId)))
          }
        }

        return Response.json(
          {
            assetId: asset.id,
            status: "ready",
            width: info.width,
            height: info.height,
            ...(asset.kind === "avatar" ? { image: mediaImageUrl(asset.id, "avatar") } : {}),
          },
          { headers: { "Cache-Control": "private, no-store" } },
        )
      }).pipe(
        Effect.catchCause(() =>
          Effect.gen(function* () {
            const uploadedKey = objectKey
            if (uploadedKey) {
              yield* bindingOperation("image-upload.delete", () =>
                context.env.MEDIA.delete(uploadedKey),
              )
            }
            yield* markFailed
            return jsonError(
              "This image did not match its file type or could not be checked. Try saving it again as JPG or PNG.",
              400,
            )
          }),
        ),
      )
    }),
  )
})

export const Route = createFileRoute("/media/upload/$mediaId")({
  server: { handlers: { PUT: routeHandler(uploadImage) } },
})
