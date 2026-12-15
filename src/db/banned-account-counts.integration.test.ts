import { describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { currentDate, utcDate } from "@/tests/test-time"

import { createPost, createUser } from "./factories"
import { listOwnedUnlistedPostReads } from "./owned-post-read-model"
import {
  countPostHearts,
  getPublicProfileRead,
  getPublishedPostRead,
  listPublicPostReads,
} from "./public-read-model"
import { comments, posts, profiles, reactions, user, userFollows } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The author has a public and an unlisted post. A fan and the account that the tests ban each
 * heart both posts, comment on the public post, and follow the author.
 */
const seedDatabase = Effect.gen(function* () {
  const database = yield* TestSqlite
  database
    .insert(user)
    .values([
      createUser({ id: "author", email: "author@example.com" }),
      createUser({ id: "fan", email: "fan@example.com" }),
      createUser({ id: "banned", email: "banned@example.com" }),
    ])
    .run()
  database
    .insert(profiles)
    .values([
      { userId: "author", username: "author", normalizedUsername: "author" },
      { userId: "fan", username: "fan", normalizedUsername: "fan" },
      { userId: "banned", username: "banned", normalizedUsername: "banned" },
    ])
    .run()
  database
    .insert(posts)
    .values([
      createPost({
        id: "public-post",
        authorId: "author",
        status: "published",
        publishedAt: utcDate("2026-01-02T00:00:00.000Z"),
      }),
      createPost({
        id: "unlisted-post",
        authorId: "author",
        status: "published",
        visibility: "unlisted",
        publishedAt: utcDate("2026-01-03T00:00:00.000Z"),
      }),
    ])
    .run()
  database
    .insert(reactions)
    .values(
      ["fan", "banned"].flatMap((userId) => [
        { postId: "public-post", userId },
        { postId: "unlisted-post", userId },
      ]),
    )
    .run()
  database
    .insert(comments)
    .values(
      ["fan", "banned"].map((authorId) => ({
        id: `${authorId}-comment`,
        postId: "public-post",
        authorId,
        content: `From ${authorId}`,
      })),
    )
    .run()
  database
    .insert(userFollows)
    .values([
      { followerId: "fan", followedUserId: "author" },
      { followerId: "banned", followedUserId: "author" },
    ])
    .run()
  return database
})

type TestDatabase = Effect.Success<typeof seedDatabase>

function ban(database: TestDatabase, banExpires: Date | null) {
  database.update(user).set({ banned: true, banExpires }).where(eq(user.id, "banned")).run()
}

const counts = Effect.gen(function* () {
  const [feed, detail, unlisted, publicHearts, profile] = yield* Effect.all(
    [
      listPublicPostReads({ cursor: null, limit: 12 }),
      getPublishedPostRead("public-post"),

      listOwnedUnlistedPostReads({
        ownerId: "author",
        username: "author",
        cursor: null,
        limit: 12,
      }),
      countPostHearts("public-post"),
      getPublicProfileRead("author"),
    ],
    { concurrency: "unbounded" },
  )
  const feedPost = feed.posts.find((post) => post.id === "public-post")
  return {
    feedHearts: feedPost?.heartCount,
    feedComments: feedPost?.commentCount,
    detailHearts: detail?.heartCount,
    unlistedHearts: unlisted.posts[0]?.heartCount,
    publicHearts,
    followers: profile?.followerCount,
  }
})

const allCounted = {
  feedHearts: 2,
  feedComments: 2,
  detailHearts: 2,
  unlistedHearts: 2,
  publicHearts: 2,
  followers: 2,
}

const bannedLeftOut = {
  feedHearts: 1,
  feedComments: 1,
  detailHearts: 1,
  unlistedHearts: 1,
  publicHearts: 1,
  followers: 1,
}

describe("counts with banned accounts", () => {
  effectTest(
    "counts every heart, comment, and follower when nobody is banned",
    () =>
      Effect.gen(function* () {
        yield* seedDatabase
        const currentCounts = yield* counts
        expect(currentCounts).toEqual(allCounted)
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "leaves out hearts, comments, and follows of a permanently banned account",
    () =>
      Effect.gen(function* () {
        const database = yield* seedDatabase
        ban(database, null)

        const currentCounts = yield* counts
        expect(currentCounts).toEqual(bannedLeftOut)
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "leaves them out during a timed ban and counts them again after it expires",
    () =>
      Effect.gen(function* () {
        const database = yield* seedDatabase
        const now = (yield* currentDate).getTime()

        ban(database, utcDate(now + DAY_MS))
        const duringBan = yield* counts
        expect(duringBan).toEqual(bannedLeftOut)

        ban(database, utcDate(now - DAY_MS))
        const afterBan = yield* counts
        expect(afterBan).toEqual(allCounted)
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
