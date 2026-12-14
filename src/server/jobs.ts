import { Effect, Schema } from "effect"

import { randomUuid } from "@/lib/server-uuid"

import { FEED_CACHE_TAG, isCacheTag, postCacheTag, SITEMAP_CACHE_TAG } from "./cache-tags"

export const mediaCleanupJobSchema = Schema.Struct({
  type: Schema.Literal("media.cleanup"),
  idempotencyKey: Schema.String.check(Schema.isMinLength(1)),
  mediaId: Schema.String.check(Schema.isUUID()),
})

export const cacheInvalidationJobSchema = Schema.Struct({
  type: Schema.Literal("cache.invalidate"),
  idempotencyKey: Schema.String.check(Schema.isMinLength(1)),
  tags: Schema.String.check(Schema.makeFilter((value) => isCacheTag(value)))
    .pipe(Schema.Array, Schema.mutable)
    .check(Schema.isMinLength(1))
    .check(Schema.isMaxLength(100)),
})

/** Re-applies Stream playback access from the post's current moderation state. */
export const videoAccessJobSchema = Schema.Struct({
  type: Schema.Literal("media.video-access"),
  idempotencyKey: Schema.String.check(Schema.isMinLength(1)),
  postId: Schema.String.check(Schema.isMinLength(1)),
})

export const internalJobSchema = Schema.Union([
  mediaCleanupJobSchema,
  cacheInvalidationJobSchema,
  videoAccessJobSchema,
])

export type InternalJob = (typeof internalJobSchema)["Type"]

export function mediaCleanupJob(mediaId: string): Extract<InternalJob, { type: "media.cleanup" }> {
  return {
    type: "media.cleanup",
    idempotencyKey: `media.cleanup:${mediaId}`,
    mediaId,
  }
}

export function videoAccessJob(
  postId: string,
  eventId: string,
): Extract<InternalJob, { type: "media.video-access" }> {
  return {
    type: "media.video-access",
    idempotencyKey: `media.video-access:${postId}:${eventId}`,
    postId,
  }
}

/** Without an idempotency key, each call creates a new job. Invalid tags are a defect. */
export const cacheInvalidationTagsJob = Effect.fn("cacheInvalidationTagsJob")(function* (
  scope: string,
  tags: readonly string[],
  idempotencyKey?: string,
) {
  const key = idempotencyKey ?? `cache.invalidate:${scope}:${yield* randomUuid}`
  const job: InternalJob = yield* Schema.decodeEffect(cacheInvalidationJobSchema, {
    errors: "all",
  })({
    type: "cache.invalidate",
    idempotencyKey: key,
    tags: [...new Set(tags)],
  }).pipe(Effect.orDie)
  return job
})

export function cacheInvalidationJob(postId: string) {
  return cacheInvalidationTagsJob(`post:${postId}`, [
    postCacheTag(postId),
    FEED_CACHE_TAG,
    SITEMAP_CACHE_TAG,
  ])
}
