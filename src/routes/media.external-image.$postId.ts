import { createFileRoute } from "@tanstack/react-router"
import { and, eq } from "drizzle-orm"
import { Effect, Schema, Result, Stream } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  type HttpClientResponse,
} from "effect/http"

import { notBannedAccount } from "@/db/account-ban"
import { createD1Database } from "@/db/d1-database"
import * as schema from "@/db/schema"
import {
  externalImageProxyUrl,
  isProxyableExternalImageUrl,
  markdownContainsImageUrl,
} from "@/lib/markdown"
import type { AppRequestContext } from "@/server"
import { cacheTagHeader, ownerCacheTag, postCacheTag } from "@/server/cache-tags"
import { bindingOperation } from "@/server/operation"
import { routeHandler } from "@/server/request-effect"

const MAX_EXTERNAL_IMAGE_BYTES = 15 * 1024 * 1024
const allowedImageTypes = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
])

function limitImageBody(body: ReadableStream<unknown>) {
  let receivedBytes = 0
  return body.pipeThrough(
    new TransformStream<unknown, Uint8Array>({
      transform(chunk, controller) {
        if (!(chunk instanceof Uint8Array)) {
          controller.error(new TypeError("External image body is not a byte stream."))
          return
        }
        receivedBytes += chunk.byteLength
        if (receivedBytes > MAX_EXTERNAL_IMAGE_BYTES) {
          controller.error(new Error("External image exceeds the upload limit."))
          return
        }
        controller.enqueue(chunk)
      },
    }),
  )
}

export function fetchExternalImage(
  sourceUrl: string,
  redirectsRemaining = 3,
): Effect.Effect<
  HttpClientResponse.HttpClientResponse | null,
  HttpClientError.HttpClientError,
  HttpClient.HttpClient
> {
  return Effect.gen(function* () {
    const response = yield* HttpClient.get(sourceUrl, {
      headers: { Accept: "image/avif,image/webp,image/*" },
    })
    if (response.status < 300 || response.status >= 400) return response
    if (redirectsRemaining === 0) return null

    const location = response.headers["location"]
    if (!location) return null
    const redirectUrl = new URL(location, sourceUrl).toString()
    if (!isProxyableExternalImageUrl(redirectUrl)) return null
    return yield* fetchExternalImage(redirectUrl, redirectsRemaining - 1)
  })
}

const deliverExternalImage = Effect.fn("Route.deliverExternalImage")(function* ({
  request,
  context,
  params,
}: {
  request: Request
  context: AppRequestContext
  params: { postId: string }
}) {
  const input = Schema.decodeUnknownResult(
    Schema.Struct({
      postId: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)),
      source: Schema.String.check(
        Schema.makeFilter((value) => URL.canParse(value) || "Invalid URL"),
      ).check(Schema.isMaxLength(2048)),
    }),
    { errors: "all" },
  )({
    postId: params.postId,
    source: new URL(request.url).searchParams.get("source"),
  })
  if (!Result.isSuccess(input) || !isProxyableExternalImageUrl(input.success.source)) {
    return new Response("Not found", { status: 404 })
  }
  const requestUrl = new URL(request.url)
  const canonicalUrl = externalImageProxyUrl(input.success.postId, input.success.source)
  if (`${requestUrl.pathname}${requestUrl.search}` !== canonicalUrl) {
    return new Response(null, {
      status: 307,
      headers: { "Cache-Control": "no-store", Location: canonicalUrl },
    })
  }

  const post = yield* bindingOperation("external-image.post", () =>
    createD1Database(context.env.DB)
      .select({
        authorId: schema.posts.authorId,
        textContent: schema.posts.textContent,
        visibility: schema.posts.visibility,
      })
      .from(schema.posts)
      .where(
        and(
          eq(schema.posts.id, input.success.postId),
          eq(schema.posts.status, "published"),
          notBannedAccount(schema.posts.authorId),
        ),
      )
      .get(),
  )
  if (!post?.textContent || !markdownContainsImageUrl(post.textContent, input.success.source)) {
    return new Response("Not found", { status: 404 })
  }

  const source = yield* fetchExternalImage(input.success.source).pipe(
    // Check each redirect target before following it.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this server route handler is the program's entry point
    Effect.provide(FetchHttpClient.layer),
  )
  if (!source || source.status < 200 || source.status >= 300) {
    return new Response("Not found", { status: 404 })
  }
  const contentType = source.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase()
  const contentLengthHeader = source.headers["content-length"]
  const contentLength = contentLengthHeader ? Number(contentLengthHeader) : null
  if (
    !contentType ||
    !allowedImageTypes.has(contentType) ||
    (contentLength !== null &&
      (!Number.isSafeInteger(contentLength) ||
        contentLength < 1 ||
        contentLength > MAX_EXTERNAL_IMAGE_BYTES))
  ) {
    return new Response("Unsupported image", { status: 415 })
  }

  const transformed = yield* bindingOperation("external-image.transform", () =>
    context.env.IMAGES.input(limitImageBody(Stream.toReadableStream(source.stream)))
      .transform({ width: 1600, height: 1600, fit: "scale-down" })
      .output({ format: "image/webp", quality: 82, anim: false }),
  ).pipe(Effect.orElseSucceed(() => null))
  if (!transformed) return new Response("Unsupported image", { status: 415 })
  const response = transformed.response()
  const headers = new Headers(response.headers)
  headers.set("Content-Type", transformed.contentType())
  headers.set("X-Content-Type-Options", "nosniff")
  headers.set(
    "Cache-Control",
    post.visibility === "public" ? "public, max-age=86400" : "private, no-store",
  )
  if (post.visibility === "public") {
    headers.set(
      "Cloudflare-CDN-Cache-Control",
      "public, max-age=604800, stale-while-revalidate=86400",
    )
    headers.set(
      "Cache-Tag",
      cacheTagHeader([postCacheTag(input.success.postId), ownerCacheTag(post.authorId)]),
    )
  }
  return new Response(response.body, { status: response.status, headers })
})

export const Route = createFileRoute("/media/external-image/$postId")({
  server: { handlers: { GET: routeHandler(deliverExternalImage) } },
})
