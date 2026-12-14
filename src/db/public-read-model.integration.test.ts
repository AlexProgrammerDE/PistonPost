import { afterEach, describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createPost, createUser } from "./factories"
import {
  getPublicSitemapCounts,
  getPublicTagRead,
  listPublicPostReads,
  listPublicPostSitemapRecords,
  listPublicProfileSitemapRecords,
  listPublicTagSitemapRecords,
  listViewerFeedHeartPostIds,
} from "./public-read-model"
import {
  mediaAssets,
  postMedia,
  posts,
  postTags,
  postViewCounts,
  profiles,
  reactions,
  tagFollows,
  tags,
  user,
  userFollows,
} from "./schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "./test-database"

let close: (() => void) | undefined

afterEach(() => {
  close?.()
  close = undefined
})

describe("following feed read model", () => {
  effectTest("returns heart state only for requested posts visible in a public feed", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values([
          createUser({ id: "viewer", email: "viewer@example.com" }),
          createUser({ id: "author", email: "author@example.com" }),
        ])
        .run()
      database
        .insert(posts)
        .values([
          createPost({
            id: "public-post",
            authorId: "author",
            status: "published",
            publishedAt: new Date("2026-01-03T00:00:00.000Z"),
          }),
          createPost({
            id: "unlisted-post",
            authorId: "author",
            status: "published",
            visibility: "unlisted",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
          }),
          createPost({ id: "draft-post", authorId: "author" }),
          createPost({
            id: "unrequested-post",
            authorId: "author",
            status: "published",
            publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
        ])
        .run()
      database
        .insert(reactions)
        .values([
          { postId: "public-post", userId: "viewer" },
          { postId: "unlisted-post", userId: "viewer" },
          { postId: "draft-post", userId: "viewer" },
          { postId: "unrequested-post", userId: "viewer" },
        ])
        .run()

      const heartPostIds = yield* listViewerFeedHeartPostIds("viewer", [
        "public-post",
        "unlisted-post",
        "draft-post",
      ]).pipe(Effect.provide(testDatabaseLayer(database)))

      expect(heartPostIds).toEqual(["public-post"])
    }),
  )

  effectTest("combines followed users and tags without duplicate or private posts", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values([
          createUser({ id: "viewer", email: "viewer@example.com", name: "Viewer" }),
          createUser({ id: "followed", email: "followed@example.com", name: "Followed" }),
          createUser({ id: "tag-author", email: "tag@example.com", name: "Tag Author" }),
          createUser({ id: "other", email: "other@example.com", name: "Other" }),
        ])
        .run()
      database
        .insert(profiles)
        .values([
          { userId: "viewer", username: "viewer", normalizedUsername: "viewer" },
          { userId: "followed", username: "followed", normalizedUsername: "followed" },
          { userId: "tag-author", username: "tag-author", normalizedUsername: "tag-author" },
          { userId: "other", username: "other", normalizedUsername: "other" },
        ])
        .run()
      database
        .insert(posts)
        .values([
          createPost({
            id: "followed-and-tagged",
            authorId: "followed",
            status: "published",
            publishedAt: new Date("2026-01-04T00:00:00.000Z"),
          }),
          createPost({
            id: "tagged",
            authorId: "tag-author",
            status: "published",
            publishedAt: new Date("2026-01-03T00:00:00.000Z"),
          }),
          createPost({
            id: "followed",
            authorId: "followed",
            status: "published",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
          }),
          createPost({
            id: "unlisted",
            authorId: "followed",
            status: "published",
            visibility: "unlisted",
            publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
          createPost({
            id: "unrelated",
            authorId: "other",
            status: "published",
            publishedAt: new Date("2025-12-31T00:00:00.000Z"),
          }),
        ])
        .run()
      database.insert(postViewCounts).values({ postId: "followed", viewCount: 42 }).run()
      database.insert(reactions).values({ postId: "followed", userId: "viewer" }).run()
      database.insert(tags).values({ id: "art", displayName: "Art", normalizedName: "art" }).run()
      database
        .insert(postTags)
        .values([
          { postId: "followed-and-tagged", tagId: "art", ordinal: 0 },
          { postId: "tagged", tagId: "art", ordinal: 0 },
        ])
        .run()
      database
        .insert(userFollows)
        .values({ followerId: "viewer", followedUserId: "followed" })
        .run()
      database.insert(tagFollows).values({ userId: "viewer", tagId: "art" }).run()

      const page = yield* listPublicPostReads({
        cursor: null,
        followingUserId: "viewer",
        limit: 12,
      }).pipe(Effect.provide(testDatabaseLayer(database)))

      expect(page.posts.map((post) => post.id)).toEqual([
        "followed-and-tagged",
        "tagged",
        "followed",
      ])
      expect(page.posts.map((post) => post.viewCount)).toEqual([0, 0, 42])
      expect(page.posts.map((post) => post.heartCount)).toEqual([0, 0, 1])
      expect(page.nextCursor).toBeNull()
    }),
  )

  effectTest("leaves the viewer's own posts out of the following feed", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values([
          createUser({ id: "viewer", email: "viewer@example.com" }),
          createUser({ id: "tag-author", email: "tag@example.com" }),
        ])
        .run()
      database
        .insert(profiles)
        .values([
          { userId: "viewer", username: "viewer", normalizedUsername: "viewer" },
          { userId: "tag-author", username: "tag-author", normalizedUsername: "tag-author" },
        ])
        .run()
      database
        .insert(posts)
        .values([
          createPost({
            id: "own-tagged",
            authorId: "viewer",
            status: "published",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
          }),
          createPost({
            id: "other-tagged",
            authorId: "tag-author",
            status: "published",
            publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
        ])
        .run()
      database.insert(tags).values({ id: "art", displayName: "Art", normalizedName: "art" }).run()
      database
        .insert(postTags)
        .values([
          { postId: "own-tagged", tagId: "art", ordinal: 0 },
          { postId: "other-tagged", tagId: "art", ordinal: 0 },
        ])
        .run()
      database.insert(tagFollows).values({ userId: "viewer", tagId: "art" }).run()

      const page = yield* listPublicPostReads({
        cursor: null,
        followingUserId: "viewer",
        limit: 12,
      }).pipe(Effect.provide(testDatabaseLayer(database)))

      expect(page.posts.map((post) => post.id)).toEqual(["other-tagged"])
    }),
  )

  effectTest("distinguishes empty tags and probationary content for search discovery", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values([
          createUser({ id: "established", email: "established@example.com" }),
          createUser({
            id: "new-author",
            email: "new@example.com",
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        ])
        .run()
      database
        .insert(profiles)
        .values([
          {
            userId: "established",
            username: "established",
            normalizedUsername: "established",
          },
          { userId: "new-author", username: "new-author", normalizedUsername: "new-author" },
        ])
        .run()
      database
        .insert(posts)
        .values([
          createPost({
            id: "trusted-post",
            authorId: "established",
            status: "published",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
          }),
          createPost({
            id: "probation-post",
            authorId: "new-author",
            status: "published",
            publishedAt: new Date(),
          }),
        ])
        .run()
      database
        .insert(tags)
        .values([
          { id: "trusted", displayName: "Trusted", normalizedName: "trusted" },
          { id: "probation", displayName: "Probation", normalizedName: "probation" },
          { id: "empty", displayName: "Empty", normalizedName: "empty" },
        ])
        .run()
      database
        .insert(postTags)
        .values([
          { postId: "trusted-post", tagId: "trusted", ordinal: 0 },
          { postId: "probation-post", tagId: "probation", ordinal: 0 },
        ])
        .run()

      const emptyTag = yield* getPublicTagRead("empty").pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(emptyTag).toBeNull()
      const probationTag = yield* getPublicTagRead("probation").pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(probationTag?.searchIndexable).toBe(false)
      const trustedTag = yield* getPublicTagRead("trusted").pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(trustedTag?.searchIndexable).toBe(true)
      const sitemapCounts = yield* getPublicSitemapCounts().pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(sitemapCounts).toEqual({
        posts: 1,
        profiles: 1,
        tags: 1,
      })
    }),
  )
})

describe("public sitemap read model", () => {
  effectTest("hydrates ordered media for sitemap pages with more than 100 posts", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      const sitemapPostCount = 125
      const sitemapPosts = Array.from({ length: sitemapPostCount }, (_, index) => {
        const id = `sitemap-post-${index.toString().padStart(3, "0")}`
        const updatedAt = new Date(Date.UTC(2026, 0, 1, 0, index))
        return createPost({
          id,
          authorId: "sitemap-author",
          type: "images",
          title: `Sitemap post ${index.toString()}`,
          status: "published",
          publishedAt: updatedAt,
          updatedAt,
        })
      })

      database
        .insert(user)
        .values(createUser({ id: "sitemap-author", email: "sitemap@example.com" }))
        .run()
      database.insert(posts).values(sitemapPosts).run()
      database
        .insert(mediaAssets)
        .values(
          sitemapPosts.flatMap((post): (typeof mediaAssets.$inferInsert)[] =>
            [0, 1].map((ordinal) => ({
              id: `${post.id}-media-${ordinal.toString()}`,
              ownerId: "sitemap-author",
              kind: "image",
              provider: "images",
              status: "ready",
              originalFilename: `${post.id}-${ordinal.toString()}.png`,
              mimeType: "image/png",
              byteSize: 1,
            })),
          ),
        )
        .run()
      database
        .insert(postMedia)
        .values(
          sitemapPosts.flatMap((post): (typeof postMedia.$inferInsert)[] =>
            [1, 0].map((ordinal) => ({
              postId: post.id,
              mediaId: `${post.id}-media-${ordinal.toString()}`,
              ordinal,
            })),
          ),
        )
        .run()

      const records = yield* listPublicPostSitemapRecords(10, 110).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )

      expect(records).toHaveLength(110)
      expect(records[0]?.id).toBe("sitemap-post-010")
      expect(records.at(-1)?.id).toBe("sitemap-post-119")
      expect(records[0]?.media.map((asset) => asset.id)).toEqual([
        "sitemap-post-010-media-0",
        "sitemap-post-010-media-1",
      ])
    }),
  )

  effectTest("keeps posts on their sitemap page when a post is edited between page fetches", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values(createUser({ id: "sitemap-author", email: "sitemap@example.com" }))
        .run()
      const postIds = ["post-a", "post-b", "post-c", "post-d"]
      database
        .insert(posts)
        .values(
          postIds.map((id, index) => {
            const publishedAt = new Date(Date.UTC(2026, 0, index + 1))
            return createPost({
              id,
              authorId: "sitemap-author",
              status: "published",
              publishedAt,
              updatedAt: publishedAt,
            })
          }),
        )
        .run()

      const firstPage = yield* listPublicPostSitemapRecords(0, 2).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      // An edit between the two page fetches must not move a post across pages.
      database
        .update(posts)
        .set({ updatedAt: new Date("2026-02-01T00:00:00.000Z") })
        .where(eq(posts.id, "post-b"))
        .run()
      const secondPage = yield* listPublicPostSitemapRecords(2, 2).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )

      expect([...firstPage, ...secondPage].map((record) => record.id)).toEqual(postIds)
      const refreshedFirstPage = yield* listPublicPostSitemapRecords(0, 2).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(refreshedFirstPage[1]?.updatedAt).toEqual(new Date("2026-02-01T00:00:00.000Z"))
    }),
  )

  effectTest("dates profiles by their latest public post and skips dot-only usernames", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      const profileUpdatedAt = new Date("2026-01-01T00:00:00.000Z")
      database
        .insert(user)
        .values([
          createUser({ id: "author", email: "author@example.com" }),
          createUser({ id: "dot", email: "dot@example.com" }),
          createUser({ id: "dots", email: "dots@example.com" }),
        ])
        .run()
      database
        .insert(profiles)
        .values([
          {
            userId: "author",
            username: "author",
            normalizedUsername: "author",
            updatedAt: profileUpdatedAt,
          },
          { userId: "dot", username: ".", normalizedUsername: ".", updatedAt: profileUpdatedAt },
          { userId: "dots", username: "..", normalizedUsername: "..", updatedAt: profileUpdatedAt },
        ])
        .run()
      database
        .insert(posts)
        .values([
          createPost({
            id: "public-post",
            authorId: "author",
            status: "published",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
            updatedAt: new Date("2026-01-03T00:00:00.000Z"),
          }),
          createPost({
            id: "unlisted-post",
            authorId: "author",
            status: "published",
            visibility: "unlisted",
            publishedAt: new Date("2026-01-04T00:00:00.000Z"),
            updatedAt: new Date("2026-01-05T00:00:00.000Z"),
          }),
          createPost({
            id: "dot-post",
            authorId: "dot",
            status: "published",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
          }),
          createPost({
            id: "dots-post",
            authorId: "dots",
            status: "published",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
          }),
        ])
        .run()

      const profileRecords = yield* listPublicProfileSitemapRecords(0, 10).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(profileRecords).toEqual([
        { username: "author", updatedAt: new Date("2026-01-03T00:00:00.000Z") },
      ])
      const sitemapCounts = yield* getPublicSitemapCounts().pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(sitemapCounts.profiles).toBe(1)
    }),
  )

  effectTest("skips legacy dot-only tags because their URLs collapse to other pages", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values(createUser({ id: "author", email: "author@example.com" }))
        .run()
      database
        .insert(profiles)
        .values({ userId: "author", username: "author", normalizedUsername: "author" })
        .run()
      database
        .insert(posts)
        .values(
          createPost({
            id: "tagged-post",
            authorId: "author",
            status: "published",
            publishedAt: new Date("2026-01-02T00:00:00.000Z"),
            updatedAt: new Date("2026-01-03T00:00:00.000Z"),
          }),
        )
        .run()
      // These tags predate the dot-only rule. /tag/. and /tag/.. resolve to /tag/ and /.
      database
        .insert(tags)
        .values([
          { id: "art", displayName: "Art", normalizedName: "art" },
          { id: "dot", displayName: ".", normalizedName: "." },
          { id: "dots", displayName: "..", normalizedName: ".." },
        ])
        .run()
      database
        .insert(postTags)
        .values([
          { postId: "tagged-post", tagId: "art", ordinal: 0 },
          { postId: "tagged-post", tagId: "dot", ordinal: 1 },
          { postId: "tagged-post", tagId: "dots", ordinal: 2 },
        ])
        .run()

      const tagRecords = yield* listPublicTagSitemapRecords(0, 10).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(tagRecords).toEqual([{ tag: "art", updatedAt: new Date("2026-01-03T00:00:00.000Z") }])
      const sitemapCounts = yield* getPublicSitemapCounts().pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(sitemapCounts.tags).toBe(1)
    }),
  )
})
