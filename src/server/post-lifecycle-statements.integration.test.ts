import { afterEach, describe, expect } from "bun:test"

import { Effect, Schema } from "effect"

import { createPost, createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { createMigratedTestDatabase } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { cacheInvalidationJob, mediaCleanupJob } from "./jobs"
import {
  postDeleteStatements,
  postPublishStatements,
  type Statement,
} from "./post-lifecycle-statements"

// The statements take the current time as a parameter, so the tests pin it.
const now = utcDate("2026-06-01T12:00:00.000Z")
const fixtureMediaId = "0b0d6c35-7f1c-4a55-9d4d-2f4b1c1e9a10"
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []
afterEach(() => {
  for (const database of databases.splice(0)) database.$client.close()
})

function fixture(status: "draft" | "published" = "published") {
  const database = createMigratedTestDatabase()
  databases.push(database)
  database
    .insert(schema.user)
    .values([
      createUser(),
      createUser({ id: "other", email: "other@example.com" }),
      createUser({ id: "admin", email: "admin@example.com", role: "admin" }),
    ])
    .run()
  database
    .insert(schema.posts)
    .values(
      createPost({
        id: "post",
        status,
        publishedAt: status === "published" ? now : null,
      }),
    )
    .run()
  database
    .insert(schema.mediaAssets)
    .values({
      id: fixtureMediaId,
      ownerId: "test-user",
      kind: "image",
      provider: "r2",
      status: "ready",
      originalFilename: "cat.png",
      mimeType: "image/png",
      byteSize: 10,
    })
    .run()
  database
    .insert(schema.postMedia)
    .values({ postId: "post", mediaId: fixtureMediaId, ordinal: 0 })
    .run()
  database
    .insert(schema.comments)
    .values({ id: "comment", postId: "post", authorId: "other", content: "Nice" })
    .run()
  database.insert(schema.reactions).values({ postId: "post", userId: "other" }).run()
  return { database, mediaId: fixtureMediaId }
}

function run(database: ReturnType<typeof createMigratedTestDatabase>, statements: Statement[]) {
  return database.$client.transaction(() =>
    statements.map(({ sql, params }) => database.$client.query(sql).run(...params).changes),
  )()
}

function count(database: ReturnType<typeof createMigratedTestDatabase>, sql: string) {
  return database.$client.query<{ count: number }, []>(sql).get()?.count
}

function deletePost(
  database: ReturnType<typeof createMigratedTestDatabase>,
  { actorId = "test-user", version = 1, mediaIds = [] as string[], audit = false } = {},
) {
  const post = {
    id: "post",
    version,
    actorId,
    mediaIds,
    audit: audit
      ? {
          id: "audit-1",
          actorId,
          action: "post.delete",
          entityType: "post",
          entityId: "post",
          metadata: { authorId: "test-user" },
        }
      : null,
  }
  return cacheInvalidationJob("post").pipe(
    Effect.flatMap((invalidation) => postDeleteStatements(post, invalidation, now.getTime())),
    Effect.map((statements) => run(database, statements).at(-1)),
  )
}

describe("atomic post deletion", () => {
  effectTest("deletes the post with its comments, hearts, tags, and queued cleanup", () =>
    Effect.gen(function* () {
      const { database, mediaId } = fixture()
      const cleanupPayload = yield* encodeJson({
        type: "media.cleanup",
        idempotencyKey: `media.cleanup:${mediaId}`,
        mediaId,
      })
      const changes = yield* deletePost(database, { mediaIds: [mediaId] })
      expect(changes).toBe(1)
      expect(
        database.$client.query("select status, version from posts where id = 'post'").get(),
      ).toEqual({ status: "deleted", version: 2 })
      expect(count(database, "select count(*) as count from comments")).toBe(0)
      expect(count(database, "select count(*) as count from reactions")).toBe(0)
      expect(
        database.$client
          .query("select kind, payload from outbox where id = ?")
          .get(`media.cleanup:${mediaId}`),
      ).toEqual({
        kind: "media.cleanup",
        payload: cleanupPayload,
      })
      expect(
        count(database, "select count(*) as count from outbox where kind = 'cache.invalidate'"),
      ).toBe(1)
      expect(count(database, "select count(*) as count from audit_events")).toBe(0)
    }),
  )

  effectTest("records an audit event when an admin deletes another user's post", () =>
    Effect.gen(function* () {
      const { database } = fixture()
      const metadata = yield* encodeJson({ authorId: "test-user" })
      const changes = yield* deletePost(database, { actorId: "admin", audit: true })
      expect(changes).toBe(1)
      expect(
        database.$client
          .query("select actor_id, action, entity_type, entity_id, metadata from audit_events")
          .get(),
      ).toEqual({
        actor_id: "admin",
        action: "post.delete",
        entity_type: "post",
        entity_id: "post",
        metadata,
      })
    }),
  )

  for (const [name, options] of [
    ["a stale version", { version: 2 }],
    ["another user", { actorId: "other", audit: true }],
  ] as const) {
    effectTest(`rejects ${name} without partial changes`, () =>
      Effect.gen(function* () {
        const { database, mediaId } = fixture()
        const before = database.$client.serialize()
        const changes = yield* deletePost(database, { ...options, mediaIds: [mediaId] })
        expect(changes).toBe(0)
        expect(database.$client.serialize()).toEqual(before)
      }),
    )
  }

  effectTest("a second delete of the same version changes nothing", () =>
    Effect.gen(function* () {
      const { database, mediaId } = fixture()
      const first = yield* deletePost(database, { mediaIds: [mediaId] })
      expect(first).toBe(1)
      const before = database.$client.serialize()
      const second = yield* deletePost(database, { mediaIds: [mediaId] })
      expect(second).toBe(0)
      expect(database.$client.serialize()).toEqual(before)
    }),
  )
})

function publish(
  database: ReturnType<typeof createMigratedTestDatabase>,
  { authorId = "test-user", version = 1 } = {},
) {
  return cacheInvalidationJob("post").pipe(
    Effect.flatMap((invalidation) =>
      postPublishStatements({ id: "post", version, authorId }, invalidation, now.getTime()),
    ),
    Effect.map((statements) => run(database, statements).at(-1)),
  )
}

describe("atomic post publishing", () => {
  effectTest("publishes the draft and queues cache invalidation together", () =>
    Effect.gen(function* () {
      const { database } = fixture("draft")
      const changes = yield* publish(database)
      expect(changes).toBe(1)
      const post = database.$client
        .query<{ status: string; version: number; published_at: number | null }, []>(
          "select status, version, published_at from posts where id = 'post'",
        )
        .get()
      expect(post?.status).toBe("published")
      expect(post?.version).toBe(2)
      expect(post?.published_at).toBeNumber()
      expect(
        count(database, "select count(*) as count from outbox where kind = 'cache.invalidate'"),
      ).toBe(1)
    }),
  )

  effectTest("rejects a draft whose file has a cleanup queued", () =>
    Effect.gen(function* () {
      const { database, mediaId } = fixture("draft")
      const cleanup = mediaCleanupJob(mediaId)
      database
        .insert(schema.outbox)
        .values({ id: cleanup.idempotencyKey, kind: cleanup.type, payload: cleanup })
        .run()
      const before = database.$client.serialize()
      const changes = yield* publish(database)
      expect(changes).toBe(0)
      expect(database.$client.serialize()).toEqual(before)
    }),
  )

  effectTest("rejects a draft whose file is no longer ready", () =>
    Effect.gen(function* () {
      const { database } = fixture("draft")
      database.$client.query("update media_assets set status = 'deleted'").run()
      const changes = yield* publish(database)
      expect(changes).toBe(0)
    }),
  )

  for (const [name, setup, options] of [
    ["a stale version", "draft", { version: 2 }],
    ["another author", "draft", { authorId: "other" }],
    ["a published post", "published", {}],
  ] as const) {
    effectTest(`rejects ${name} without queueing invalidation`, () =>
      Effect.gen(function* () {
        const { database } = fixture(setup)
        const before = database.$client.serialize()
        const changes = yield* publish(database, options)
        expect(changes).toBe(0)
        expect(database.$client.serialize()).toEqual(before)
      }),
    )
  }
})
