import { afterEach, describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { findReportTargetOwner } from "./content-report-targets"
import { createPost, createUser } from "./factories"
import { comments, posts, profiles, user } from "./schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "./test-database"

let close: (() => void) | undefined

afterEach(() => {
  close?.()
  close = undefined
})

function seedDatabase() {
  const database = createMigratedTestDatabase()
  close = () => {
    database.$client.close()
  }
  database
    .insert(user)
    .values([
      createUser({ id: "author", email: "author@example.com" }),
      createUser({ id: "banned", email: "banned@example.com", banned: true }),
    ])
    .run()
  database
    .insert(profiles)
    .values([
      { userId: "author", username: "author", normalizedUsername: "author" },
      { userId: "banned", username: "banned", normalizedUsername: "banned" },
    ])
    .run()
  database
    .insert(posts)
    .values([
      createPost({
        id: "author-post",
        authorId: "author",
        status: "published",
        publishedAt: new Date("2026-01-01T00:00:00.000Z"),
      }),
      createPost({
        id: "banned-post",
        authorId: "banned",
        status: "published",
        publishedAt: new Date("2026-01-02T00:00:00.000Z"),
      }),
      createPost({ id: "draft-post", authorId: "author", status: "draft" }),
    ])
    .run()
  database
    .insert(comments)
    .values([
      { id: "author-comment", postId: "author-post", authorId: "author", content: "Visible" },
      { id: "banned-comment", postId: "author-post", authorId: "banned", content: "Hidden" },
      {
        id: "comment-on-banned-post",
        postId: "banned-post",
        authorId: "author",
        content: "On a hidden post",
      },
    ])
    .run()
  return database
}

describe("content report targets", () => {
  effectTest("finds the postOwner of visible posts, comments, and profiles", () =>
    Effect.gen(function* () {
      const database = seedDatabase()

      const postOwner = yield* findReportTargetOwner({ type: "post", id: "author-post" }).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(postOwner).toEqual({
        ownerId: "author",
      })
      const commentOwner = yield* findReportTargetOwner({
        type: "comment",
        id: "author-comment",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(commentOwner).toEqual({ ownerId: "author" })
      const profileOwner = yield* findReportTargetOwner({
        type: "profile",
        normalizedUsername: "author",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(profileOwner).toEqual({ ownerId: "author" })
      const draftOwner = yield* findReportTargetOwner({ type: "post", id: "draft-post" }).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(draftOwner).toBeNull()
    }),
  )

  effectTest("does not find content hidden by an active ban", () =>
    Effect.gen(function* () {
      const database = seedDatabase()

      const bannedPostOwner = yield* findReportTargetOwner({
        type: "post",
        id: "banned-post",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(bannedPostOwner).toBeNull()
      const bannedCommentOwner = yield* findReportTargetOwner({
        type: "comment",
        id: "banned-comment",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(bannedCommentOwner).toBeNull()
      const hiddenPostCommentOwner = yield* findReportTargetOwner({
        type: "comment",
        id: "comment-on-banned-post",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(hiddenPostCommentOwner).toBeNull()
      const bannedProfileOwner = yield* findReportTargetOwner({
        type: "profile",
        normalizedUsername: "banned",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(bannedProfileOwner).toBeNull()

      database
        .update(user)
        .set({ banExpires: new Date(Date.now() - 60_000) })
        .where(eq(user.id, "banned"))
        .run()

      const unbannedPostOwner = yield* findReportTargetOwner({
        type: "post",
        id: "banned-post",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(unbannedPostOwner).toEqual({
        ownerId: "banned",
      })
      const unbannedProfileOwner = yield* findReportTargetOwner({
        type: "profile",
        normalizedUsername: "banned",
      }).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(unbannedProfileOwner).toEqual({ ownerId: "banned" })
    }),
  )
})
