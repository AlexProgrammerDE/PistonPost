import { createFileRoute } from "@tanstack/react-router"
import { DateTime, Effect, Schema, Result } from "effect"

import { query } from "@/db/database-service"
import { imageDeliveryQuery } from "@/db/media-read-model"
import type * as schema from "@/db/schema"
import {
  AVATAR_IMAGE_SIZE,
  isMediaImageVariantAllowed,
  isResponsiveMediaImageVariant,
  MEDIA_IMAGE_CACHE_VERSIONS,
  mediaImageUrl,
  parseMediaImageAnimation,
  parseResponsiveMediaWidth,
  responsiveMediaImageMaxWidth,
  SOCIAL_MEDIA_IMAGE_MAX_SIZE,
  shouldPreserveMediaImageAnimation,
  type MediaImageAnimation,
  type MediaImageVariant,
} from "@/lib/media-image"
import type { AppRequestContext } from "@/server"
import { createRequestAuthEffect } from "@/server/auth"
import { byteStream } from "@/server/byte-stream"
import { cacheTagHeader, mediaCacheTag, ownerCacheTag, postCacheTag } from "@/server/cache-tags"
import { requestValidatorsMatch } from "@/server/http-cache"
import { canViewMedia, mediaAudience } from "@/server/media-access"
import { authApiOperation, bindingOperation } from "@/server/operation"
import { routeHandler } from "@/server/request-effect"

const variants = {
  avatar: {
    width: AVATAR_IMAGE_SIZE,
    height: AVATAR_IMAGE_SIZE,
    fit: "cover" as const,
    quality: 82,
  },
  feed: { width: 1280, height: 1280, fit: "scale-down" as const, quality: 82 },
  detail: { width: 2400, height: 2400, fit: "scale-down" as const, quality: 88 },
  thumbnail: { width: 480, height: 360, fit: "cover" as const, quality: 76 },
  og: {
    width: SOCIAL_MEDIA_IMAGE_MAX_SIZE,
    height: SOCIAL_MEDIA_IMAGE_MAX_SIZE,
    fit: "scale-down" as const,
    quality: 95,
  },
} as const

const routeInput = Schema.Struct({
  mediaId: Schema.String.check(Schema.isUUID()),
  variant: Schema.Literals(["avatar", "feed", "detail", "thumbnail", "og"]),
})

type ImageHandlerArguments = {
  request: Request
  context: AppRequestContext
  params: { mediaId: string; variant: string }
}

type ResolvedImageRequest = {
  readonly animation: MediaImageAnimation
  readonly asset: typeof schema.mediaAssets.$inferSelect
  readonly postId: string | null
  readonly postAuthorId: string | null
  readonly publiclyCacheable: boolean
  readonly requestedWidth: number | undefined
  readonly r2Key: string
  readonly variant: MediaImageVariant
}

const resolveImageRequest = Effect.fn("Route.resolveImageRequest")(function* ({
  request,
  context,
  params,
}: ImageHandlerArguments) {
  const input = Schema.decodeUnknownResult(routeInput, { errors: "all" })(params)
  if (!Result.isSuccess(input)) return new Response("Not found", { status: 404 })
  const searchParams = new URL(request.url).searchParams
  const requestedWidth = parseResponsiveMediaWidth(searchParams.get("width"))
  if (requestedWidth === null) return new Response("Not found", { status: 404 })
  const animation = parseMediaImageAnimation(searchParams.get("animation"))
  if (animation === null) return new Response("Not found", { status: 404 })
  const canonicalUrl = mediaImageUrl(
    input.success.mediaId,
    input.success.variant,
    requestedWidth,
    animation,
  )
  const requestUrl = new URL(request.url)
  if (`${requestUrl.pathname}${requestUrl.search}` !== canonicalUrl) {
    return new Response(null, {
      status: 307,
      headers: { "Cache-Control": "no-store", Location: canonicalUrl },
    })
  }

  const [row] = yield* query("media-image.read", (database) =>
    imageDeliveryQuery(database, input.success.mediaId),
  )
  if (!row?.asset.r2Key) return new Response("Not found", { status: 404 })
  const avatarRequest = input.success.variant === "avatar"
  if (
    !isMediaImageVariantAllowed(row.asset.kind, input.success.variant) ||
    (avatarRequest && !row.avatarOwnerId)
  ) {
    return new Response("Not found", { status: 404 })
  }

  if (requestedWidth !== undefined) {
    if (!isResponsiveMediaImageVariant(input.success.variant)) {
      return new Response("Not found", { status: 404 })
    }
    const maxWidth = responsiveMediaImageMaxWidth(row.asset, input.success.variant)
    if (requestedWidth > maxWidth) return new Response("Not found", { status: 404 })
  }

  const isPublished = row.postStatus === "published"
  const audience = mediaAudience({
    published: isPublished || row.asset.kind === "avatar",
    authorBanned: row.postAuthorBanned || row.avatarOwnerBanned,
  })
  if (audience !== "public") {
    const auth = yield* createRequestAuthEffect(context)
    const session = yield* authApiOperation("media-image.session", () =>
      auth.api.getSession({ headers: request.headers }),
    )
    const now = yield* DateTime.nowAsDate
    if (!canViewMedia(audience, row.asset.ownerId, session?.user, now)) {
      return new Response("Not found", { status: 404 })
    }
  }

  const resolved: ResolvedImageRequest = {
    animation,
    asset: row.asset,
    postId: row.postId,
    postAuthorId: row.postAuthorId,
    publiclyCacheable:
      audience === "public" &&
      ((isPublished && row.visibility === "public") || row.asset.kind === "avatar"),
    requestedWidth,
    r2Key: row.asset.r2Key,
    variant: input.success.variant,
  }
  return resolved
})

function imageEntityTag(image: ResolvedImageRequest, object: R2Object) {
  const rendition =
    image.requestedWidth === undefined ? "default" : `width-${image.requestedWidth.toString()}`
  return `"${object.etag}-${image.variant}-v${MEDIA_IMAGE_CACHE_VERSIONS[
    image.variant
  ].toString()}-${rendition}-${image.animation}"`
}

const imageResponseHeaders = Effect.fn("Route.imageResponseHeaders")(function* (
  image: ResolvedImageRequest,
  object: R2Object,
  responseHeaders?: HeadersInit,
) {
  const headers = new Headers(responseHeaders)
  headers.set("Content-Type", image.variant === "og" ? "image/jpeg" : "image/webp")
  headers.set("ETag", imageEntityTag(image, object))
  headers.set("Last-Modified", object.uploaded.toUTCString())
  headers.set("X-Content-Type-Options", "nosniff")
  headers.set(
    "Cache-Control",
    image.publiclyCacheable
      ? image.asset.kind === "avatar"
        ? "public, max-age=3600"
        : "public, max-age=31536000, immutable"
      : "private, no-store",
  )
  if (image.publiclyCacheable) {
    const cacheTag = yield* cacheTagHeader([
      mediaCacheTag(image.asset.id),
      ...(image.asset.ownerId ? [ownerCacheTag(image.asset.ownerId)] : []),
      // An administrator can add media to another author's post, so tag the author as well.
      ...(image.postAuthorId ? [ownerCacheTag(image.postAuthorId)] : []),
      ...(image.postId ? [postCacheTag(image.postId)] : []),
    ])
    headers.set("Cache-Tag", cacheTag)
  }
  return headers
})

const notModifiedResponse = Effect.fn("Route.notModifiedResponse")(function* (
  request: Request,
  image: ResolvedImageRequest,
  object: R2Object,
) {
  const headers = yield* imageResponseHeaders(image, object)
  return requestValidatorsMatch(request, headers.get("ETag") ?? "", object.uploaded)
    ? new Response(null, { status: 304, headers })
    : undefined
})

const deliverImage = Effect.fn("Route.deliverImage")(function* (arguments_: ImageHandlerArguments) {
  const image = yield* resolveImageRequest(arguments_)
  if (image instanceof Response) return image

  const object = yield* bindingOperation("media-image.get", () =>
    arguments_.context.env.MEDIA.get(image.r2Key),
  )
  if (!object) return new Response("Not found", { status: 404 })
  const notModified = yield* notModifiedResponse(arguments_.request, image, object)
  if (notModified) return notModified

  const selected = variants[image.variant]
  const transform: ImageTransform =
    image.requestedWidth === undefined
      ? { width: selected.width, height: selected.height, fit: selected.fit }
      : image.variant === "avatar"
        ? { width: image.requestedWidth, height: image.requestedWidth, fit: "cover" }
        : { width: image.requestedWidth, fit: "scale-down" }
  const transformed = yield* bindingOperation("media-image.transform", () =>
    arguments_.context.env.IMAGES.input(byteStream(object.body))
      .transform(transform)
      .output({
        format: image.variant === "og" ? "image/jpeg" : "image/webp",
        quality: selected.quality,
        anim: shouldPreserveMediaImageAnimation(
          image.asset.mimeType,
          image.variant,
          image.animation,
        ),
      }),
  ).pipe(Effect.orElseSucceed(() => null))
  if (!transformed) {
    // Keep the failure short-lived so a fixed transform or replacement image recovers quickly.
    return new Response("Unsupported image", {
      status: 415,
      headers: { "Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff" },
    })
  }
  const response = transformed.response()
  const headers = yield* imageResponseHeaders(image, object, response.headers)
  headers.set("Content-Type", transformed.contentType())
  return new Response(response.body, { status: response.status, headers })
})

const deliverImageHead = Effect.fn("Route.deliverImageHead")(function* (
  arguments_: ImageHandlerArguments,
) {
  const image = yield* resolveImageRequest(arguments_)
  if (image instanceof Response) return image

  const object = yield* bindingOperation("media-image.head", () =>
    arguments_.context.env.MEDIA.head(image.r2Key),
  )
  if (!object) return new Response("Not found", { status: 404 })
  const notModified = yield* notModifiedResponse(arguments_.request, image, object)
  if (notModified) return notModified
  const headers = yield* imageResponseHeaders(image, object)
  return new Response(null, { status: 200, headers })
})

export const Route = createFileRoute("/media/image/$mediaId/$variant")({
  server: { handlers: { GET: routeHandler(deliverImage), HEAD: routeHandler(deliverImageHead) } },
})
