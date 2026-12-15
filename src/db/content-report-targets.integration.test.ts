import { describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { DateTime, Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { findReportTargetOwner } from "./content-report-targets"
import { createPost, createUser } from "./factories"
import { comments, posts, profiles, user } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

const seedDatabase = Effect.gen(function* () {
  const database = yield* TestSqlite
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
        publishedAt: utcDate("2026-01-01T00:00:00.000Z"),
      }),
      createPost({
        id: "banned-post",
        authorId: "banned",
        status: "published",
        publishedAt: utcDate("2026-01-02T00:00:00.000Z"),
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
})

describe("content report targets", () => {
  effectTest(
    "finds the postOwner of visible posts, comments, and profiles",
    () =>
      Effect.gen(function* () {
        yield* seedDatabase

        const postOwner = yield* findReportTargetOwner({ type: "post", id: "author-post" })
        expect(postOwner).toEqual({
          ownerId: "author",
        })
        const commentOwner = yield* findReportTargetOwner({
          type: "comment",
          id: "author-comment",
        })
        expect(commentOwner).toEqual({ ownerId: "author" })
        const profileOwner = yield* findReportTargetOwner({
          type: "profile",
          normalizedUsername: "author",
        })
        expect(profileOwner).toEqual({ ownerId: "author" })
        const draftOwner = yield* findReportTargetOwner({ type: "post", id: "draft-post" })
        expect(draftOwner).toBeNull()
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "does not find content hidden by an active ban",
    () =>
      Effect.gen(function* () {
        const database = yield* seedDatabase

        const bannedPostOwner = yield* findReportTargetOwner({
          type: "post",
          id: "banned-post",
        })
        expect(bannedPostOwner).toBeNull()
        const bannedCommentOwner = yield* findReportTargetOwner({
          type: "comment",
          id: "banned-comment",
        })
        expect(bannedCommentOwner).toBeNull()
        const hiddenPostCommentOwner = yield* findReportTargetOwner({
          type: "comment",
          id: "comment-on-banned-post",
        })
        expect(hiddenPostCommentOwner).toBeNull()
        const bannedProfileOwner = yield* findReportTargetOwner({
          type: "profile",
          normalizedUsername: "banned",
        })
        expect(bannedProfileOwner).toBeNull()

        const now = yield* DateTime.now
        database
          .update(user)
          .set({ banExpires: now.pipe(DateTime.subtract({ minutes: 1 }), DateTime.toDateUtc) })
          .where(eq(user.id, "banned"))
          .run()

        const unbannedPostOwner = yield* findReportTargetOwner({
          type: "post",
          id: "banned-post",
        })
        expect(unbannedPostOwner).toEqual({
          ownerId: "banned",
        })
        const unbannedProfileOwner = yield* findReportTargetOwner({
          type: "profile",
          normalizedUsername: "banned",
        })
        expect(unbannedProfileOwner).toEqual({ ownerId: "banned" })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
