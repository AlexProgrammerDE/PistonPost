import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { createPost, createUser } from "./factories"
import { listOwnedUnlistedPostReads } from "./owned-post-read-model"
import { comments, posts, profiles, reactions, user } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

const seedDatabase = Effect.gen(function* () {
  const database = yield* TestSqlite
  database
    .insert(user)
    .values([
      createUser({ id: "owner", email: "owner@example.com", name: "Owner" }),
      createUser({ id: "other", email: "other@example.com", name: "Other" }),
    ])
    .run()
  database
    .insert(profiles)
    .values([
      { userId: "owner", username: "Owner", normalizedUsername: "owner" },
      { userId: "other", username: "other", normalizedUsername: "other" },
    ])
    .run()
  const sameTime = utcDate("2026-01-03T00:00:00.000Z")
  database
    .insert(posts)
    .values([
      createPost({
        id: "unlisted-c",
        authorId: "owner",
        status: "published",
        visibility: "unlisted",
        publishedAt: sameTime,
      }),
      createPost({
        id: "unlisted-b",
        authorId: "owner",
        status: "published",
        visibility: "unlisted",
        publishedAt: sameTime,
      }),
      createPost({
        id: "unlisted-a",
        authorId: "owner",
        status: "published",
        visibility: "unlisted",
        publishedAt: utcDate("2026-01-01T00:00:00.000Z"),
      }),
      createPost({
        id: "public",
        authorId: "owner",
        status: "published",
        publishedAt: utcDate("2026-01-04T00:00:00.000Z"),
      }),
      createPost({ id: "unlisted-draft", authorId: "owner", visibility: "unlisted" }),
      createPost({
        id: "unlisted-moderated",
        authorId: "owner",
        status: "moderated",
        visibility: "unlisted",
        publishedAt: utcDate("2026-01-05T00:00:00.000Z"),
      }),
      createPost({
        id: "unlisted-deleted",
        authorId: "owner",
        status: "deleted",
        visibility: "unlisted",
        publishedAt: utcDate("2026-01-05T00:00:00.000Z"),
      }),
      createPost({
        id: "other-unlisted",
        authorId: "other",
        status: "published",
        visibility: "unlisted",
        publishedAt: utcDate("2026-01-06T00:00:00.000Z"),
      }),
    ])
    .run()
  return database
})

describe("owned unlisted posts read model", () => {
  effectTest(
    "lists only the owner's published unlisted posts, newest first",
    () =>
      Effect.gen(function* () {
        const database = yield* seedDatabase
        database
          .insert(reactions)
          .values([
            { postId: "unlisted-b", userId: "owner" },
            { postId: "unlisted-b", userId: "other" },
          ])
          .run()
        database
          .insert(comments)
          .values({ id: "comment", postId: "unlisted-b", authorId: "other", content: "Nice" })
          .run()

        const page = yield* listOwnedUnlistedPostReads({
          ownerId: "owner",
          username: "owner",
          cursor: null,
          limit: 12,
        })

        expect(page.posts.map((post) => post.id)).toEqual([
          "unlisted-c",
          "unlisted-b",
          "unlisted-a",
        ])
        expect(page.nextCursor).toBeNull()
        const hydrated = page.posts.find((post) => post.id === "unlisted-b")
        expect(hydrated).toMatchObject({
          visibility: "unlisted",
          heartCount: 2,
          commentCount: 1,
          author: { id: "owner", username: "Owner", normalizedUsername: "owner", name: "Owner" },
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "pages with a cursor through posts that share a publish time",
    () =>
      Effect.gen(function* () {
        yield* seedDatabase

        const first = yield* listOwnedUnlistedPostReads({
          ownerId: "owner",
          username: "owner",
          cursor: null,
          limit: 1,
        })
        expect(first.posts.map((post) => post.id)).toEqual(["unlisted-c"])
        expect(first.nextCursor).toEqual({
          publishedAt: utcDate("2026-01-03T00:00:00.000Z"),
          id: "unlisted-c",
        })

        const second = yield* listOwnedUnlistedPostReads({
          ownerId: "owner",
          username: "owner",
          cursor: first.nextCursor,
          limit: 1,
        })
        expect(second.posts.map((post) => post.id)).toEqual(["unlisted-b"])

        const last = yield* listOwnedUnlistedPostReads({
          ownerId: "owner",
          username: "owner",
          cursor: second.nextCursor,
          limit: 1,
        })
        expect(last.posts.map((post) => post.id)).toEqual(["unlisted-a"])
        expect(last.nextCursor).toBeNull()
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "returns nothing when the viewer looks at another user's profile",
    () =>
      Effect.gen(function* () {
        yield* seedDatabase

        const onOtherProfile = yield* listOwnedUnlistedPostReads({
          ownerId: "owner",
          username: "other",
          cursor: null,
          limit: 12,
        })
        const visitorOnOwnerProfile = yield* listOwnedUnlistedPostReads({
          ownerId: "other",
          username: "owner",
          cursor: null,
          limit: 12,
        })

        expect(onOtherProfile).toEqual({ posts: [], nextCursor: null })
        expect(visitorOnOwnerProfile).toEqual({ posts: [], nextCursor: null })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
