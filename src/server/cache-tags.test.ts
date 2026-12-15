import { describe, expect, it } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import {
  cacheTagHeader,
  isCacheTag,
  mediaCacheTag,
  ownerCacheTag,
  postCacheTag,
} from "./cache-tags"

describe("Workers Cache tags", () => {
  it("encodes record identities into valid purge tags", () => {
    const tags = [
      mediaCacheTag("image, one"),
      ownerCacheTag("Björk Example"),
      postCacheTag("post/one"),
    ]

    expect(tags.every((tag) => isCacheTag(tag))).toBeTrue()
    expect(tags).toEqual([
      "pistonpost-media-image%2C%20one",
      "pistonpost-owner-Bj%C3%B6rk%20Example",
      "pistonpost-post-post%2Fone",
    ])
  })

  effectTest("deduplicates headers and rejects values Cloudflare would silently drop", () =>
    Effect.gen(function* () {
      const header = yield* cacheTagHeader([
        "pistonpost-feed",
        "pistonpost-feed",
        "pistonpost-sitemap",
      ])
      expect(header).toBe("pistonpost-feed,pistonpost-sitemap")

      const tooLong = postCacheTag("a".repeat(1024))
      const error = yield* Effect.flip(
        cacheTagHeader(["pistonpost-feed", "invalid tag", "invalid,tag", tooLong]),
      )
      expect(error._tag).toBe("CacheTagError")
      expect(error.tags).toEqual(["invalid tag", "invalid,tag", tooLong])
    }),
  )
})
