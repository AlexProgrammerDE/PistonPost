import { afterEach, describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createPost, createUser } from "./factories"
import { listOwnedUnlistedPostReads } from "./owned-post-read-model"
import {
  countPostHearts,
  getPublicProfileRead,
  getPublishedPostRead,
  listPublicPostReads,
} from "./public-read-model"
import { comments, posts, profiles, reactions, user, userFollows } from "./schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "./test-database"

let close: (() => void) | undefined

afterEach(() => {
  close?.()
  close = undefined
})

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The author has a public and an unlisted post. A fan and the account that the tests ban each
 * heart both posts, comment on the public post, and follow the author.
 */
function seedDatabase() {
  const database = createMigratedTestDatabase()
  close = () => {
    database.$client.close()
  }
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
        publishedAt: new Date("2026-01-02T00:00:00.000Z"),
      }),
      createPost({
        id: "unlisted-post",
        authorId: "author",
        status: "published",
        visibility: "unlisted",
        publishedAt: new Date("2026-01-03T00:00:00.000Z"),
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
}

type TestDatabase = ReturnType<typeof seedDatabase>

function ban(database: TestDatabase, banExpires: Date | null) {
  database.update(user).set({ banned: true, banExpires }).where(eq(user.id, "banned")).run()
}

function counts(database: TestDatabase) {
  return Effect.gen(function* () {
    const [feed, detail, unlisted, publicHearts, profile] = yield* Effect.all(
      [
        listPublicPostReads({ cursor: null, limit: 12 }).pipe(
          Effect.provide(testDatabaseLayer(database)),
        ),
        getPublishedPostRead("public-post").pipe(Effect.provide(testDatabaseLayer(database))),

        listOwnedUnlistedPostReads({
          ownerId: "author",
          username: "author",
          cursor: null,
          limit: 12,
        }).pipe(Effect.provide(testDatabaseLayer(database))),
        countPostHearts("public-post").pipe(Effect.provide(testDatabaseLayer(database))),
        getPublicProfileRead("author").pipe(Effect.provide(testDatabaseLayer(database))),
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
}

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
  effectTest("counts every heart, comment, and follower when nobody is banned", () =>
    Effect.gen(function* () {
      const currentCounts = yield* counts(seedDatabase())
      expect(currentCounts).toEqual(allCounted)
    }),
  )

  effectTest("leaves out hearts, comments, and follows of a permanently banned account", () =>
    Effect.gen(function* () {
      const database = seedDatabase()
      ban(database, null)

      const currentCounts = yield* counts(database)
      expect(currentCounts).toEqual(bannedLeftOut)
    }),
  )

  effectTest("leaves them out during a timed ban and counts them again after it expires", () =>
    Effect.gen(function* () {
      const database = seedDatabase()

      ban(database, new Date(Date.now() + DAY_MS))
      const duringBan = yield* counts(database)
      expect(duringBan).toEqual(bannedLeftOut)

      ban(database, new Date(Date.now() - DAY_MS))
      const afterBan = yield* counts(database)
      expect(afterBan).toEqual(allCounted)
    }),
  )
})
