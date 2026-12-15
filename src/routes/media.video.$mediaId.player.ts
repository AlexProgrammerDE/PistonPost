import { createFileRoute } from "@tanstack/react-router"
import { Effect, Schema, Result } from "effect"

import { VIDEO_THUMBNAIL_CACHE_VERSION } from "@/lib/video-thumbnail"
import type { AppRequestContext } from "@/server"
import { cacheTagHeader } from "@/server/cache-tags"
import { routeHandler } from "@/server/request-effect"
import { getDeliverableVideo } from "@/server/video-delivery"

const videoPlayer = Effect.fn("Route.videoPlayer")(function* ({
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
  if (!Result.isSuccess(mediaId)) return new Response("Not found", { status: 404 })

  const video = yield* getDeliverableVideo(request, context, mediaId.success)
  if (!video) return new Response("Not found", { status: 404 })
  const player = new URL(`https://iframe.videodelivery.net/${video.streamUid}`)
  player.searchParams.set(
    "poster",
    new URL(
      `/media/video/${mediaId.success}/thumbnail?v=${VIDEO_THUMBNAIL_CACHE_VERSION.toString()}`,
      context.runtime.config.PUBLIC_APP_URL,
    ).toString(),
  )

  const cacheTag = video.publiclyCacheable ? yield* cacheTagHeader(video.cacheTags) : undefined
  return new Response(null, {
    status: 302,
    headers: {
      Location: player.toString(),
      "Cache-Control": video.publiclyCacheable ? "public, max-age=3600" : "private, no-store",
      ...(cacheTag ? { "Cache-Tag": cacheTag } : {}),
    },
  })
})

export const Route = createFileRoute("/media/video/$mediaId/player")({
  server: { handlers: { GET: routeHandler(videoPlayer) } },
})
