import { describe, expect } from "bun:test"

import { Cause, Clock, Effect, Exit } from "effect"

import { cacheInvalidationJob } from "@/server/jobs"
import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { createPost, createUser } from "./factories"
import { postEditStatements } from "./post-edit-statements"
import { mediaAssets, postMedia, posts, user } from "./schema"
import { type createMigratedTestDatabase, scopedTestDatabase } from "./test-database"

function seed(database: ReturnType<typeof createMigratedTestDatabase>) {
  database
    .insert(user)
    .values([
      createUser(),
      createUser({ id: "other", email: "other@example.com" }),
      createUser({ id: "admin", email: "admin@example.com", role: "admin" }),
    ])
    .run()
  database
    .insert(posts)
    .values(
      createPost({
        id: "post",
        type: "images",
        status: "published",
        publishedAt: utcDate("2026-01-01T00:00:00.000Z"),
        textContent: null,
      }),
    )
    .run()
  const ids = ["media-1", "media-2", "media-3"]
  database
    .insert(mediaAssets)
    .values(
      ids.map((id) => ({
        id,
        ownerId: "test-user",
        kind: "image" as const,
        provider: "r2" as const,
        status: "ready" as const,
        originalFilename: "cat.png",
        mimeType: "image/png",
        byteSize: 10,
        altText: "Original",
        providerMetadata: { editPostId: "post" },
      })),
    )
    .run()
  const [first = "", second = "", added = ""] = ids
  database
    .insert(postMedia)
    .values([
      { postId: "post", mediaId: first, ordinal: 0, caption: "Keep this caption" },
      { postId: "post", mediaId: second, ordinal: 1 },
    ])
    .run()
  return { database, first, second, added }
}

// Closes the database when the test ends, also when the test body fails.
const fixture = scopedTestDatabase(seed)

const save = (
  database: ReturnType<typeof createMigratedTestDatabase>,
  images: { id: string; altText: string }[] | undefined,
  version = 1,
  actorId = "test-user",
) =>
  Effect.gen(function* () {
    const invalidate = yield* cacheInvalidationJob("post")
    const now = yield* Clock.currentTimeMillis
    const statements = yield* postEditStatements(
      {
        id: "post",
        version,
        actorId,
        title: "Edited gallery",
        textContent: null,
        visibility: "unlisted",
        tags: [{ id: "tag-cats", display: "Cats", normalized: "cats", ordinal: 0 }],
        images,
      },
      invalidate,
      now,
    )
    const changes = database.$client.transaction(() =>
      statements.map(({ sql, params }) => database.$client.query(sql).run(...params).changes),
    )()
    return changes.at(-1)
  })

describe("atomic post edits", () => {
  effectTest("adds, removes, reorders, and edits alt text while preserving captions", () =>
    Effect.gen(function* () {
      const { database, first, second, added } = yield* fixture
      const changed = yield* save(database, [
        { id: added, altText: "New cat" },
        { id: first, altText: "Updated cat" },
      ])
      expect(changed).toBe(1)
      expect(
        database.$client
          .query("select media_id, ordinal, caption from post_media order by ordinal")
          .all(),
      ).toEqual([
        { media_id: added, ordinal: 0, caption: null },
        { media_id: first, ordinal: 1, caption: "Keep this caption" },
      ])
      expect(
        database.$client.query("select alt_text from media_assets where id = ?").get(first),
      ).toEqual({ alt_text: "Updated cat" })
      expect(
        database.$client
          .query("select version, title, visibility from posts where id = 'post'")
          .get(),
      ).toEqual({ version: 2, title: "Edited gallery", visibility: "unlisted" })
      expect(
        database.$client
          .query("select payload from outbox where id = ?")
          .get(`media.cleanup:${second}`),
      ).toBeTruthy()
      expect(
        database.$client
          .query("select count(*) as count from outbox where kind = 'cache.invalidate'")
          .get(),
      ).toEqual({ count: 1 })
      expect(
        database.$client
          .query("select display_name from tags join post_tags on tags.id = post_tags.tag_id")
          .get(),
      ).toEqual({ display_name: "Cats" })
      const resaved = yield* save(
        database,
        [
          { id: first, altText: "" },
          { id: added, altText: "" },
        ],
        2,
      )
      expect(resaved).toBe(1)
      expect(
        database.$client.query("select alt_text from media_assets where id = ?").get(first),
      ).toEqual({ alt_text: null })
    }),
  )

  effectTest("a stale save changes neither gallery, metadata, tags, nor cleanup work", () =>
    Effect.gen(function* () {
      const { database, first, second, added } = yield* fixture
      yield* save(database, [
        { id: second, altText: "Winner" },
        { id: first, altText: "Kept" },
      ])
      const before = database.$client.serialize()
      const changed = yield* save(database, [{ id: added, altText: "Stale" }])
      expect(changed).toBe(0)
      expect(database.$client.serialize()).toEqual(before)
    }),
  )

  for (const invalid of [
    "foreign",
    "wrong-post",
    "attached-elsewhere",
    "pending",
    "video",
    "cleanup",
    "missing",
    "unauthorized",
    "deleted",
  ] as const) {
    effectTest(`rejects ${invalid} without partial changes`, () =>
      Effect.gen(function* () {
        const { database, added } = yield* fixture
        if (invalid === "foreign")
          database.$client.run("update media_assets set owner_id = 'other' where id = ?", [added])
        if (invalid === "wrong-post")
          database.$client.run("update media_assets set provider_metadata = '{}' where id = ?", [
            added,
          ])
        if (invalid === "pending")
          database.$client.run("update media_assets set status = 'pending' where id = ?", [added])
        if (invalid === "video")
          database.$client.run("update media_assets set kind = 'video' where id = ?", [added])
        if (invalid === "cleanup")
          database.$client.run(
            "insert into outbox (id, kind, payload) values (?, 'media.cleanup', '{}')",
            [`media.cleanup:${added}`],
          )
        if (invalid === "deleted")
          database.$client.run("update posts set status = 'deleted' where id = 'post'")
        if (invalid === "attached-elsewhere") {
          database
            .insert(posts)
            .values(createPost({ id: "elsewhere" }))
            .run()
          database
            .insert(postMedia)
            .values({ postId: "elsewhere", mediaId: added, ordinal: 0 })
            .run()
        }
        const before = database.$client.serialize()
        const changed = yield* save(
          database,
          [{ id: invalid === "missing" ? "missing" : added, altText: "Changed" }],
          1,
          invalid === "unauthorized" ? "other" : "test-user",
        )
        expect(changed).toBe(0)
        expect(database.$client.serialize()).toEqual(before)
      }),
    )
  }

  effectTest("admins can retain another owner's images and add images on their behalf", () =>
    Effect.gen(function* () {
      const { database, first, added } = yield* fixture
      database.$client.run("update media_assets set owner_id = 'admin' where id = ?", [added])
      const changed = yield* save(
        database,
        [
          { id: added, altText: "Added" },
          { id: first, altText: "Retained" },
        ],
        1,
        "admin",
      )
      expect(changed).toBe(1)
      expect(
        database.$client.query("select owner_id from media_assets where id = ?").get(added),
      ).toEqual({ owner_id: "test-user" })
    }),
  )

  effectTest("metadata-only saves preserve the current gallery", () =>
    Effect.gen(function* () {
      const { database } = yield* fixture
      const before = database.$client.query("select * from post_media order by ordinal").all()
      const changed = yield* save(database, undefined)
      expect(changed).toBe(1)
      expect(database.$client.query("select * from post_media order by ordinal").all()).toEqual(
        before,
      )
    }),
  )

  effectTest("rolls back the complete edit if a later statement fails", () =>
    Effect.gen(function* () {
      const { database, added } = yield* fixture
      database.$client.run(
        "create trigger reject_post_edit before update on posts begin select raise(abort, 'test failure'); end",
      )
      const before = database.$client.serialize()
      const exit = yield* Effect.exit(save(database, [{ id: added, altText: "Changed" }]))
      expect(Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined).toHaveProperty(
        "message",
        expect.stringContaining("test failure"),
      )
      expect(database.$client.serialize()).toEqual(before)
    }),
  )

  effectTest("saves a full 150-image gallery with bounded statement parameters", () =>
    Effect.gen(function* () {
      const { database } = yield* fixture
      const images = Array.from({ length: 150 }, (_, index) => ({
        id: `gallery-image-${index}`,
        altText: "Cat",
      }))
      database
        .insert(mediaAssets)
        .values(
          images.map(({ id }) => ({
            id,
            ownerId: "test-user",
            kind: "image" as const,
            provider: "r2" as const,
            status: "ready" as const,
            originalFilename: "cat.png",
            mimeType: "image/png",
            byteSize: 10,
            providerMetadata: { editPostId: "post" },
          })),
        )
        .run()
      const changed = yield* save(database, images)
      expect(changed).toBe(1)
      expect(database.$client.query("select count(*) as count from post_media").get()).toEqual({
        count: 150,
      })
      const invalidate = yield* cacheInvalidationJob("post")
      expect(
        database.$client.query("select media_id from post_media order by ordinal").all(),
      ).toEqual(images.map(({ id }) => ({ media_id: id })))
      const now = yield* Clock.currentTimeMillis
      const statements = yield* postEditStatements(
        {
          id: "post",
          version: 2,
          actorId: "test-user",
          title: "Gallery",
          textContent: null,
          visibility: "public",
          tags: [],
          images,
        },
        invalidate,
        now,
      )
      expect(statements.every(({ params }) => params.length < 20)).toBe(true)
    }),
  )
})
