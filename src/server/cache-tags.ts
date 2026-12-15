import { Effect, Schema } from "effect"

const CACHE_TAG_PATTERN = /^[!-~]{1,1024}$/u

export const FEED_CACHE_TAG = "pistonpost-feed"
export const SITEMAP_CACHE_TAG = "pistonpost-sitemap"

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
export class CacheTagError extends Schema.TaggedError<
  CacheTagError,
  { readonly brand: unique symbol }
>()("CacheTagError", { tags: Schema.Array(Schema.String) }) {}

// Encoding keeps the tag printable ASCII without spaces or commas. `cacheTagHeader` and the cache
// invalidation job reject a tag that is still invalid, for example one that is too long.
function scopedCacheTag(scope: "media" | "owner" | "post", id: string) {
  return `pistonpost-${scope}-${encodeURIComponent(id)}`
}

export function mediaCacheTag(mediaId: string) {
  return scopedCacheTag("media", mediaId)
}

export function postCacheTag(postId: string) {
  return scopedCacheTag("post", postId)
}

export function ownerCacheTag(userId: string) {
  return scopedCacheTag("owner", userId)
}

export function isCacheTag(value: string) {
  return CACHE_TAG_PATTERN.test(value) && !value.includes(",")
}

/** Joins unique tags into a `Cache-Tag` header. Fails on a tag Cloudflare would silently drop. */
export function cacheTagHeader(tags: readonly string[]): Effect.Effect<string, CacheTagError> {
  const uniqueTags = Array.from(new Set(tags))
  const invalidTags = uniqueTags.filter((tag) => !isCacheTag(tag))
  return invalidTags.length > 0
    ? Effect.fail(CacheTagError.make({ tags: invalidTags }))
    : Effect.succeed(uniqueTags.join(","))
}
