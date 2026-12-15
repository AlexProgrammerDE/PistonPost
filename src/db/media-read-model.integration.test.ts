import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { createPost, createUser } from "./factories"
import { imageDeliveryQuery, ownedMediaStatusQuery } from "./media-read-model"
import { mediaAssets, postMedia, posts, user } from "./schema"
import { scopedTestDatabase } from "./test-database"

describe("owned media status", () => {
  effectTest("reads a full gallery within D1 limits and excludes other or unrequested media", () =>
    Effect.gen(function* () {
      const { database } = yield* scopedTestDatabase((db) => ({ database: db }))
      database
        .insert(user)
        .values([
          createUser({ id: "owner" }),
          createUser({ id: "other", email: "other@example.com" }),
        ])
        .run()
      const mediaIds = Array.from({ length: 150 }, (_, index) => `media-${index}`)
      const otherId = "other-media"
      const unrequestedId = "unrequested-media"
      database
        .insert(mediaAssets)
        .values(
          [...mediaIds, otherId, unrequestedId].map((id): typeof mediaAssets.$inferInsert => ({
            id,
            ownerId: id === otherId ? "other" : "owner",
            kind: "image",
            provider: "r2",
            status: "ready",
            originalFilename: "image.png",
            mimeType: "image/png",
            byteSize: 1,
          })),
        )
        .run()

      const query = yield* ownedMediaStatusQuery(database, "owner", mediaIds)
      expect(query.toSQL().params).toHaveLength(2)
      const rows = yield* Effect.promise(() => query.execute())
      expect(new Set(rows.map(({ id }) => id))).toEqual(new Set(mediaIds))
      expect(rows.every(({ status }) => status === "ready")).toBe(true)
      const otherQuery = yield* ownedMediaStatusQuery(database, "owner", [otherId])
      const otherRows = yield* Effect.promise(() => otherQuery.execute())
      expect(otherRows).toEqual([])
    }),
  )
})

describe("image delivery", () => {
  type PostSetup = Partial<typeof posts.$inferInsert> & { id: string }

  // Attaches one image to each post in the given order. The read must not depend on that order.
  const deliveredPostId = Effect.fnUntraced(function* (attached: readonly PostSetup[]) {
    const { database } = yield* scopedTestDatabase((db) => ({ database: db }))
    database
      .insert(user)
      .values([
        createUser({ id: "author" }),
        createUser({ id: "banned", email: "banned@example.com", banned: true }),
      ])
      .run()
    const mediaId = "media"
    database
      .insert(mediaAssets)
      .values({
        id: mediaId,
        ownerId: "author",
        kind: "image",
        provider: "r2",
        status: "ready",
        r2Key: mediaId,
        originalFilename: "image.png",
        mimeType: "image/png",
        byteSize: 1,
      })
      .run()
    for (const post of attached) {
      database
        .insert(posts)
        .values(createPost({ authorId: "author", type: "images", textContent: null, ...post }))
        .run()
      database.insert(postMedia).values({ postId: post.id, mediaId, ordinal: 0 }).run()
    }
    const rows = yield* Effect.promise(() => imageDeliveryQuery(database, mediaId))
    expect(rows).toHaveLength(1)
    return rows[0]?.postId
  }, Effect.scoped)

  const published = { status: "published", publishedAt: utcDate(0) } as const

  effectTest("uses a public post over a draft that holds the same image", () =>
    Effect.gen(function* () {
      const postId = yield* deliveredPostId([{ id: "a-draft" }, { id: "b-public", ...published }])
      expect(postId).toBe("b-public")
    }),
  )

  effectTest("uses an unlisted post over a public post by a banned author", () =>
    Effect.gen(function* () {
      const postId = yield* deliveredPostId([
        { id: "a-banned", authorId: "banned", ...published },
        { id: "b-unlisted", visibility: "unlisted", ...published },
      ])
      expect(postId).toBe("b-unlisted")
    }),
  )

  effectTest("picks the same post whatever order the image was attached in", () =>
    Effect.gen(function* () {
      const first = { id: "a-public", ...published }
      const second = { id: "b-public", ...published }
      const forward = yield* deliveredPostId([first, second])
      const reverse = yield* deliveredPostId([second, first])
      expect(forward).toBe("a-public")
      expect(reverse).toBe("a-public")
    }),
  )
})
