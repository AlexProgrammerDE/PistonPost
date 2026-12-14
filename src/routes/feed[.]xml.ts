import { createFileRoute } from "@tanstack/react-router"
import { Effect } from "effect"

import { listPublicAtomFeedRecords } from "@/db/atom-feed-read-model"
import { databaseClient } from "@/db/database-service"
import { buildAtomFeedXml } from "@/lib/atom-feed"
import type { AppRequestContext } from "@/server"
import { FEED_CACHE_TAG } from "@/server/cache-tags"
import { routeHandler } from "@/server/request-effect"

const atomFeed = Effect.fn("Route.atomFeed")(function* ({
  request,
  context,
}: {
  request: Request
  context: AppRequestContext
}) {
  let body: string | null = null
  if (request.method !== "HEAD") {
    const records = yield* Effect.flatMap(databaseClient, listPublicAtomFeedRecords)
    body = buildAtomFeedXml(context.runtime.config.PUBLIC_APP_URL.origin, records)
  }
  return new Response(body, {
    headers: {
      "Cache-Control": "public, max-age=0",
      "Cache-Tag": FEED_CACHE_TAG,
      "Cloudflare-CDN-Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
      "Content-Type": "application/atom+xml; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  })
})

export const Route = createFileRoute("/feed.xml")({
  server: { handlers: { GET: routeHandler(atomFeed), HEAD: routeHandler(atomFeed) } },
})
