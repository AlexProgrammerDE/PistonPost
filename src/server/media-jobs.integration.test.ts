import { describe, expect } from "bun:test"
import assert from "node:assert/strict"

import { eq } from "drizzle-orm"
import { Clock, Effect } from "effect"

import { createPost, createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"
import { currentDate, utcDate } from "@/tests/test-time"

import { cacheInvalidationJob, mediaCleanupJob } from "./jobs"
import {
  authorVideoPostIds,
  mediaAttachedToLivePost,
  settleMediaCleanupInUse,
  syncPostVideoAccess,
} from "./media-jobs"
import { makeOutboxRepository } from "./outbox-repository"
import { postDeleteStatements } from "./post-lifecycle-statements"

const mediaId = "00000000-0000-4000-8000-000000000001"

const setup = Effect.fn(function* (status: "published" | "moderated" | "deleted" | "draft") {
  const db = yield* TestSqlite
  db.insert(schema.user).values(createUser()).run()
  const post = createPost({
    id: "post",
    type: "video",
    status,
    textContent: null,
    publishedAt: status === "draft" ? null : yield* currentDate,
  })
  db.insert(schema.posts).values(post).run()
  db.insert(schema.mediaAssets)
    .values({
      id: mediaId,
      ownerId: "test-user",
      kind: "video",
      provider: "stream",
      status: "ready",
      streamUid: "stream-video",
      originalFilename: "clip.mp4",
      mimeType: "video/mp4",
      byteSize: 128,
    })
    .run()
  db.insert(schema.postMedia).values({ postId: "post", mediaId, ordinal: 0 }).run()
  return db
})

function sync() {
  const updates: [string, boolean][] = []
  return syncPostVideoAccess("post", (uid, required) => {
    updates.push([uid, required])
    return Promise.resolve()
  }).pipe(Effect.map((reason) => ({ reason, updates })))
}

describe("post video access", () => {
  effectTest(
    "requires signed URLs while a post is hidden and lifts them after restore",
    () =>
      Effect.gen(function* () {
        const db = yield* setup("moderated")
        const hidden = yield* sync()
        expect(hidden).toEqual({
          reason: "signed-urls-required",
          updates: [["stream-video", true]],
        })
        db.update(schema.posts)
          .set({ status: "published" })
          .where(eq(schema.posts.id, "post"))
          .run()
        // A late replay of the hide job follows the restored state.
        const restored = yield* sync()
        expect(restored).toEqual({
          reason: "public-playback",
          updates: [["stream-video", false]],
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "requires signed URLs while the author is banned and lifts them after the ban",
    () =>
      Effect.gen(function* () {
        const db = yield* setup("published")
        const postIds = yield* authorVideoPostIds("test-user")
        expect(postIds).toEqual(["post"])
        db.update(schema.user).set({ banned: true }).where(eq(schema.user.id, "test-user")).run()
        const banned = yield* sync()
        expect(banned).toEqual({
          reason: "signed-urls-required",
          updates: [["stream-video", true]],
        })
        // An expired ban no longer applies.
        const now = yield* Clock.currentTimeMillis
        db.update(schema.user)
          .set({ banExpires: utcDate(now - 1000) })
          .where(eq(schema.user.id, "test-user"))
          .run()
        const banExpired = yield* sync()
        expect(banExpired).toEqual({
          reason: "public-playback",
          updates: [["stream-video", false]],
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "skips posts that are gone and tolerates videos Stream already removed",
    () =>
      Effect.gen(function* () {
        const db = yield* setup("deleted")
        const gone = yield* sync()
        expect(gone).toEqual({ reason: "post-unavailable", updates: [] })
        db.update(schema.posts)
          .set({ status: "moderated" })
          .where(eq(schema.posts.id, "post"))
          .run()
        const removed = yield* syncPostVideoAccess("post", () =>
          failedRequest(
            Object.assign(new Error("Video not found"), {
              name: "NotFoundError",
              code: 10_003,
              statusCode: 404,
            }),
          ),
        )
        expect(removed).toBe("signed-urls-required")
      }),
    { layer: migratedTestDatabaseLayer },
  )
})

describe("media cleanup guard", () => {
  effectTest(
    "keeps media shown by a live post and releases it once the post is deleted",
    () =>
      Effect.gen(function* () {
        const db = yield* setup("published")
        const published = yield* mediaAttachedToLivePost(mediaId)
        expect(published).toBe(true)
        db.update(schema.posts)
          .set({ status: "moderated" })
          .where(eq(schema.posts.id, "post"))
          .run()
        const moderated = yield* mediaAttachedToLivePost(mediaId)
        expect(moderated).toBe(true)
        db.update(schema.posts).set({ status: "deleted" }).where(eq(schema.posts.id, "post")).run()
        const deleted = yield* mediaAttachedToLivePost(mediaId)
        expect(deleted).toBe(false)
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "does not protect media attached only to a draft",
    () =>
      Effect.gen(function* () {
        yield* setup("draft")
        const attached = yield* mediaAttachedToLivePost(mediaId)
        expect(attached).toBe(false)
      }),
    { layer: migratedTestDatabaseLayer },
  )
})

describe("media cleanup that found its media in use", () => {
  effectTest(
    "lets the post deletion queue a fresh cleanup for the same media",
    () =>
      Effect.gen(function* () {
        const db = yield* setup("published")
        const job = mediaCleanupJob(mediaId)
        const outbox = yield* makeOutboxRepository
        // A cleanup queued earlier, for example by a canceled upload, runs after the post went live.
        yield* outbox.ensure(job.idempotencyKey, job.type, job)
        const claim = yield* outbox.claim(job.idempotencyKey)
        assert.ok(claim._tag === "Claimed", "The cleanup was not claimed.")
        yield* settleMediaCleanupInUse(job.idempotencyKey, claim.attempt)

        const invalidation = yield* cacheInvalidationJob("post")
        const now = yield* Clock.currentTimeMillis
        const statements = yield* postDeleteStatements(
          { id: "post", version: 1, actorId: "test-user", mediaIds: [mediaId], audit: null },
          invalidation,
          now,
        )
        db.$client.transaction(() => {
          for (const { sql, params } of statements) db.$client.query(sql).run(...params)
        })()

        expect(
          db
            .select({ status: schema.posts.status })
            .from(schema.posts)
            .where(eq(schema.posts.id, "post"))
            .get(),
        ).toEqual({ status: "deleted" })
        const reclaimed = yield* outbox.claim(job.idempotencyKey)
        expect(reclaimed).toMatchObject({
          _tag: "Claimed",
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "leaves a successor's claim alone",
    () =>
      Effect.gen(function* () {
        const db = yield* setup("published")
        const job = mediaCleanupJob(mediaId)
        const outbox = yield* makeOutboxRepository
        yield* outbox.ensure(job.idempotencyKey, job.type, job)
        const claim = yield* outbox.claim(job.idempotencyKey)
        assert.ok(claim._tag === "Claimed", "The cleanup was not claimed.")

        yield* settleMediaCleanupInUse(job.idempotencyKey, claim.attempt + 1)

        expect(
          db
            .select({ attempts: schema.outbox.attempts, processedAt: schema.outbox.processedAt })
            .from(schema.outbox)
            .where(eq(schema.outbox.id, job.idempotencyKey))
            .get(),
        ).toEqual({ attempts: claim.attempt, processedAt: null })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
