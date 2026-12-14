import { createFileRoute } from "@tanstack/react-router"
import { Schema, SchemaGetter, Effect, SchemaIssue, Option } from "effect"

import type { D1DatabaseClient } from "@/db/d1-database"
import { databaseClient } from "@/db/database-service"
import {
  getPublicSitemapCounts,
  listPublicPostSitemapRecords,
  listPublicProfileSitemapRecords,
  listPublicTagSitemapRecords,
} from "@/db/public-read-model"
import {
  SITEMAP_PAGE_SIZES,
  buildPostSitemapXml,
  buildProfileSitemapXml,
  buildStaticSitemapXml,
  buildTagSitemapXml,
  sitemapPageCount,
} from "@/lib/sitemap"
import type { AppRequestContext } from "@/server"
import { SITEMAP_CACHE_TAG } from "@/server/cache-tags"
import { routeHandler } from "@/server/request-effect"

const sitemapKindSchema = Schema.Literals(["static", "posts", "profiles", "tags"])
const sitemapPageSchema = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.Finite, {
    decode: SchemaGetter.transformEffect((value) =>
      Effect.try({
        try: () => Number(value),
        catch: () => new SchemaIssue.InvalidValue({ message: "Invalid number" }),
      }),
    ),
    encode: SchemaGetter.passthrough(),
  }),
)
  .check(Schema.isInt())
  .check(Schema.isGreaterThan(0))

const sitemapBody = Effect.fn("Route.sitemapBody")(function* (
  database: D1DatabaseClient,
  origin: string,
  kind: typeof sitemapKindSchema.Type,
  page: number,
  method: string,
) {
  const counts = yield* getPublicSitemapCounts(database)
  const pageCount = kind === "static" ? 1 : sitemapPageCount(kind, counts[kind])
  if (page > pageCount) return { found: false } as const
  if (method === "HEAD") return { found: true, body: null } as const
  if (kind === "static") return { found: true, body: buildStaticSitemapXml(origin) } as const

  const limit = SITEMAP_PAGE_SIZES[kind]
  const offset = (page - 1) * limit
  if (kind === "posts") {
    const records = yield* listPublicPostSitemapRecords(database, offset, limit)
    return { found: true, body: buildPostSitemapXml(origin, records) } as const
  }
  if (kind === "profiles") {
    const records = yield* listPublicProfileSitemapRecords(database, offset, limit)
    return { found: true, body: buildProfileSitemapXml(origin, records) } as const
  }
  const records = yield* listPublicTagSitemapRecords(database, offset, limit)
  const body = buildTagSitemapXml(origin, records)
  return { found: true, body } as const
})

const sitemapPage = Effect.fn("Route.sitemapPage")(function* ({
  request,
  context,
  params,
}: {
  request: Request
  context: AppRequestContext
  params: { kind: string; page: string }
}) {
  const decodedKind = Schema.decodeUnknownOption(sitemapKindSchema)(params.kind)
  const decodedPage = Schema.decodeOption(sitemapPageSchema)(params.page)
  if (Option.isNone(decodedKind) || Option.isNone(decodedPage)) {
    return new Response("Sitemap page not found.", { status: 404 })
  }
  const kind = decodedKind.value
  const page = decodedPage.value
  const origin = context.runtime.config.PUBLIC_APP_URL.origin
  const database = yield* databaseClient
  const sitemap = yield* sitemapBody(database, origin, kind, page, request.method)
  if (!sitemap.found) return new Response("Sitemap page not found.", { status: 404 })

  return new Response(sitemap.body, {
    headers: {
      "Cache-Control": "public, max-age=0",
      "Cache-Tag": SITEMAP_CACHE_TAG,
      "Cloudflare-CDN-Cache-Control": "public, max-age=600, stale-while-revalidate=3600",
      "Content-Type": "application/xml; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  })
})

export const Route = createFileRoute("/sitemaps/$kind/$page")({
  server: { handlers: { GET: routeHandler(sitemapPage), HEAD: routeHandler(sitemapPage) } },
})
