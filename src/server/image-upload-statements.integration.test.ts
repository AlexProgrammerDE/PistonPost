import { afterEach, describe, expect, test } from "bun:test"

import { Effect, Schema } from "effect"

import { createPost, createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { createMigratedTestDatabase } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"

import {
  finalizeImageUploadStatements,
  reserveImageUploadKeyStatement,
} from "./image-upload-statements"
import { mediaCleanupJob, mediaCleanupJobSchema } from "./jobs"
import type { Statement } from "./post-lifecycle-statements"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []
afterEach(() => {
  for (const database of databases.splice(0)) database.$client.close()
})

type Database = ReturnType<typeof createMigratedTestDatabase>

function fixture(kind: "image" | "avatar") {
  const database = createMigratedTestDatabase()
  databases.push(database)
  database.insert(schema.user).values(createUser()).run()
  database
    .insert(schema.profiles)
    .values({ userId: "test-user", username: "test-user", normalizedUsername: "test-user" })
    .run()
  database
    .insert(schema.posts)
    .values(createPost({ id: "post", type: "images", textContent: null }))
    .run()
  const assetId = "00000000-0000-4000-8000-000000000001"
  database
    .insert(schema.mediaAssets)
    .values({
      id: assetId,
      ownerId: "test-user",
      kind,
      provider: "r2",
      status: "pending",
      originalFilename: "cat.png",
      mimeType: "image/png",
      byteSize: 10,
      providerMetadata: kind === "image" ? { postId: "post", ordinal: 0 } : {},
    })
    .run()
  return { database, assetId, r2Key: `users/test-user/images/${assetId}/checksum` }
}

function run(database: Database, statements: Statement[]) {
  return database.$client.transaction(() =>
    statements.map(({ sql, params }) => database.$client.query(sql).run(...params).changes),
  )()
}

function runFinalize(
  database: Database,
  ...arguments_: Parameters<typeof finalizeImageUploadStatements>
) {
  return finalizeImageUploadStatements(...arguments_).pipe(
    Effect.map((statements) => run(database, statements)),
  )
}

function finalized(assetId: string, r2Key: string, finalizeToken = "finalize-token") {
  return {
    assetId,
    r2Key,
    finalizeToken,
    mimeType: "image/png",
    byteSize: 10,
    width: 64,
    height: 32,
    checksum: "checksum",
    providerMetadata: { postId: "post", ordinal: 0, placeholderColor: null },
  }
}

function avatarTarget(assetId: string) {
  return {
    kind: "avatar" as const,
    userId: "test-user",
    image: `/media/image/${assetId}/avatar`,
    auditEventId: `audit-${assetId}`,
  }
}

function cancel(database: Database, assetId: string) {
  database.$client.run("insert into outbox (id, kind, payload) values (?, 'media.cleanup', '{}')", [
    `media.cleanup:${assetId}`,
  ])
}

describe("image upload finalization", () => {
  effectTest("marks a draft image ready and attaches it to the draft", () =>
    Effect.gen(function* () {
      const { database, assetId, r2Key } = fixture("image")
      expect(run(database, [reserveImageUploadKeyStatement(assetId, r2Key)])).toEqual([1])
      const changes = yield* runFinalize(database, finalized(assetId, r2Key), {
        kind: "draft-image",
        postId: "post",
        ordinal: 0,
      })
      expect(changes).toEqual([1, 1])
      expect(
        database.$client
          .query("select status, r2_key, width, height from media_assets where id = ?")
          .get(assetId),
      ).toEqual({ status: "ready", r2_key: r2Key, width: 64, height: 32 })
      expect(database.$client.query("select post_id, ordinal from post_media").all()).toEqual([
        { post_id: "post", ordinal: 0 },
      ])
    }),
  )

  test("does not reserve a key for a cancelled upload", () => {
    const { database, assetId, r2Key } = fixture("image")
    cancel(database, assetId)
    expect(run(database, [reserveImageUploadKeyStatement(assetId, r2Key)])).toEqual([0])
  })

  effectTest("a cancelled upload cannot become ready or join the post", () =>
    Effect.gen(function* () {
      const { database, assetId, r2Key } = fixture("image")
      run(database, [reserveImageUploadKeyStatement(assetId, r2Key)])
      cancel(database, assetId)
      const before = database.$client.serialize()
      const changes = yield* runFinalize(database, finalized(assetId, r2Key), {
        kind: "draft-image",
        postId: "post",
        ordinal: 0,
      })
      expect(changes).toEqual([0, 0])
      expect(database.$client.serialize()).toEqual(before)
    }),
  )

  effectTest("an upload that finishes after the draft was posted stays off the post", () =>
    Effect.gen(function* () {
      const { database, assetId, r2Key } = fixture("image")
      run(database, [reserveImageUploadKeyStatement(assetId, r2Key)])
      database.$client.run(
        "update posts set status = 'published', published_at = 1 where id = 'post'",
      )
      const changes = yield* runFinalize(database, finalized(assetId, r2Key), {
        kind: "draft-image",
        postId: "post",
        ordinal: 0,
      })
      expect(changes).toEqual([0, 0])
      expect(
        database.$client.query("select status from media_assets where id = ?").get(assetId),
      ).toEqual({ status: "pending" })
      expect(database.$client.query("select post_id from post_media").all()).toEqual([])
    }),
  )

  effectTest("a failed upload cannot become ready", () =>
    Effect.gen(function* () {
      const { database, assetId, r2Key } = fixture("image")
      run(database, [reserveImageUploadKeyStatement(assetId, r2Key)])
      database.$client.run("update media_assets set status = 'failed' where id = ?", [assetId])
      const changes = yield* runFinalize(database, finalized(assetId, r2Key), {
        kind: "edit-image",
      })
      expect(changes).toEqual([0])
    }),
  )

  effectTest("a losing parallel attempt skips the avatar follow-ups", () =>
    Effect.gen(function* () {
      const { database, assetId, r2Key } = fixture("avatar")
      run(database, [reserveImageUploadKeyStatement(assetId, r2Key)])
      const previousAvatarId = "00000000-0000-4000-8000-000000000004"
      database.$client.run("update profiles set avatar_media_id = ? where user_id = 'test-user'", [
        previousAvatarId,
      ])
      const avatar = (auditEventId: string) => ({
        kind: "avatar" as const,
        userId: "test-user",
        image: `/media/image/${assetId}/avatar`,
        auditEventId,
      })
      const firstChanges = yield* runFinalize(
        database,
        finalized(assetId, r2Key, "first-attempt"),
        avatar("first"),
      )
      expect(firstChanges).toEqual([1, 1, 1, 1, 1])
      expect(
        database.$client
          .query("select avatar_media_id from profiles where user_id = 'test-user'")
          .get(),
      ).toEqual({ avatar_media_id: assetId })
      expect(database.$client.query("select image from user where id = 'test-user'").get()).toEqual(
        {
          image: `/media/image/${assetId}/avatar`,
        },
      )
      expect(database.$client.query("select id from outbox").all()).toEqual([
        { id: `media.cleanup:${previousAvatarId}` },
      ])

      const before = database.$client.serialize()
      const secondChanges = yield* runFinalize(
        database,
        // A parallel attempt carries its own finalize token.
        finalized(assetId, r2Key, "second-attempt"),
        avatar("second"),
      )
      expect(secondChanges).toEqual([0, 0, 0, 0, 0])
      expect(database.$client.serialize()).toEqual(before)
    }),
  )

  effectTest("parallel avatar replacements queue cleanup for every replaced avatar", () =>
    Effect.gen(function* () {
      const { database, assetId: first, r2Key: firstKey } = fixture("avatar")
      const second = "00000000-0000-4000-8000-000000000002"
      const secondKey = `users/test-user/avatars/${second}/checksum`
      database
        .insert(schema.mediaAssets)
        .values({
          id: second,
          ownerId: "test-user",
          kind: "avatar",
          provider: "r2",
          status: "pending",
          originalFilename: "cat.png",
          mimeType: "image/png",
          byteSize: 10,
          providerMetadata: {},
        })
        .run()
      const original = "00000000-0000-4000-8000-000000000003"
      database.$client.run("update profiles set avatar_media_id = ? where user_id = 'test-user'", [
        original,
      ])
      run(database, [reserveImageUploadKeyStatement(first, firstKey)])
      run(database, [reserveImageUploadKeyStatement(second, secondKey)])
      yield* runFinalize(database, finalized(first, firstKey), avatarTarget(first))
      yield* runFinalize(database, finalized(second, secondKey), avatarTarget(second))

      expect(
        database.$client
          .query("select avatar_media_id from profiles where user_id = 'test-user'")
          .get(),
      ).toEqual({ avatar_media_id: second })
      expect(
        database.$client
          .query("select json_extract(payload, '$.mediaId') as mediaId from outbox order by rowid")
          .all(),
      ).toEqual([{ mediaId: original }, { mediaId: first }])
      const payloads = yield* Effect.forEach(
        database.$client
          .query<{ payload: string }, []>("select payload from outbox order by rowid")
          .all(),
        ({ payload }) => Schema.decodeEffect(Schema.fromJsonString(mediaCleanupJobSchema))(payload),
        { concurrency: 1 },
      )
      expect(payloads).toEqual([mediaCleanupJob(original), mediaCleanupJob(first)])
    }),
  )
})
