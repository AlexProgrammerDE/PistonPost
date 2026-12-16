import { describe, expect } from "bun:test"
import assert from "node:assert/strict"

import { eq } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"

import { createPost, createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"

import {
  accountDeletionStoreLayer,
  confirmAccountDeleted,
  deleteOwnedAccountMedia,
  scheduleAccountCachePurge,
  startAccountDeletion,
  verifyAccountPurge,
  type AccountDeletionParams,
  type AccountDeletionWorkflowBinding,
} from "./account-deletion-steps"
import { accountMediaPurgeLayer } from "./account-media-purge"
import type { InternalJob } from "./jobs"

const setup = Effect.fn(function* () {
  const db = yield* TestSqlite
  db.insert(schema.user).values(createUser()).run()
  db.insert(schema.mediaAssets)
    .values({
      id: "asset",
      ownerId: "test-user",
      kind: "image",
      provider: "r2",
      status: "ready",
      r2Key: "image",
      streamUid: "video",
      originalFilename: "image.png",
      mimeType: "image/png",
      byteSize: 128,
    })
    .run()
  const queued: InternalJob[] = []
  const store = yield* Layer.build(
    accountDeletionStoreLayer((job) => {
      queued.push(job)
      return Promise.resolve()
    }),
  )
  const input = { userId: "test-user", mediaIds: ["asset"] }
  return { db, store, queued, input }
})

describe("native account deletion steps", () => {
  effectTest(
    "keeps unfinished provider cleanup resumable and records completion after deletion",
    () =>
      Effect.gen(function* () {
        const { db, store, input } = yield* setup()
        let fail = true
        const providers: string[] = []
        const purge = yield* Layer.build(
          accountMediaPurgeLayer({
            deleteR2: () => {
              providers.push("r2")
              return Promise.resolve()
            },
            deleteStream: () => {
              providers.push("stream")
              return fail ? failedRequest(new Error("unavailable")) : Promise.resolve()
            },
            deleteRecord: (id) => {
              db.delete(schema.mediaAssets).where(eq(schema.mediaAssets.id, id)).run()
              return Promise.resolve()
            },
          }),
        )
        const services = Context.merge(store, purge)
        const purgeFailure = yield* deleteOwnedAccountMedia(input).pipe(
          Effect.provideContext(services),
          Effect.flip,
        )
        expect(purgeFailure).toMatchObject({ assetId: "asset", operation: "stream" })
        expect(db.select().from(schema.mediaAssets).all()).toHaveLength(1)
        const verifyFailure = yield* verifyAccountPurge(input).pipe(
          Effect.provideContext(store),
          Effect.flip,
        )
        expect(verifyFailure).toMatchObject({ _tag: "AccountDeletionIncomplete" })
        expect(db.select().from(schema.auditEvents).all()).toHaveLength(0)
        fail = false
        const purged = yield* deleteOwnedAccountMedia(input).pipe(Effect.provideContext(services))
        expect(purged).toEqual({ deleted: 1 })
        expect(providers).toEqual(["r2", "stream", "r2", "stream"])
        const verified = yield* verifyAccountPurge(input).pipe(Effect.provideContext(store))
        expect(verified).toEqual({ complete: true })
        expect(db.select().from(schema.auditEvents).get()).toMatchObject({
          action: "account.deletion-complete",
          entityId: "test-user",
          metadata: { mediaCount: 1 },
        })
        const purgedAgain = yield* deleteOwnedAccountMedia(input).pipe(
          Effect.provideContext(services),
        )
        expect(purgedAgain).toEqual({ deleted: 0 })
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "retains the cache job's stable replay identity and count",
    () =>
      Effect.gen(function* () {
        const { store, queued, input } = yield* setup()
        const scheduled = yield* scheduleAccountCachePurge(input).pipe(Effect.provideContext(store))
        expect(scheduled).toEqual({ scheduled: 1 })
        expect(queued).toEqual([
          {
            type: "cache.invalidate",
            idempotencyKey: "cache.invalidate:account:test-user",
            tags: ["pistonpost-owner-test-user", "pistonpost-feed", "pistonpost-sitemap"],
          },
        ])
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "purges and verifies more owned media than D1 allows as bound parameters",
    () =>
      Effect.gen(function* () {
        const { db, store } = yield* setup()
        const mediaIds = Array.from({ length: 150 }, (_, index) => `bulk-${index.toString()}`)
        for (const id of mediaIds)
          db.insert(schema.mediaAssets)
            .values({
              id,
              ownerId: "test-user",
              kind: "image",
              provider: "r2",
              status: "ready",
              r2Key: id,
              originalFilename: `${id}.png`,
              mimeType: "image/png",
              byteSize: 128,
            })
            .run()
        const input = { userId: "test-user", mediaIds }
        // D1 rejects statements with more than 100 bound parameters. Bun's SQLite allows more.
        const prepare = db.$client.prepare.bind(db.$client)
        db.$client.prepare = (query: string) => {
          assert.ok((query.match(/\?/gu)?.length ?? 0) <= 100, "too many SQL variables")
          return prepare(query)
        }
        const purge = yield* Layer.build(
          accountMediaPurgeLayer({
            deleteR2: () => Promise.resolve(),
            deleteStream: () => Promise.resolve(),
            deleteRecord: (id) => {
              db.delete(schema.mediaAssets).where(eq(schema.mediaAssets.id, id)).run()
              return Promise.resolve()
            },
          }),
        )
        const services = Context.merge(store, purge)
        const purged = yield* deleteOwnedAccountMedia(input).pipe(Effect.provideContext(services))
        expect(purged).toEqual({ deleted: 150 })
        const verified = yield* verifyAccountPurge(input).pipe(Effect.provideContext(store))
        expect(verified).toEqual({ complete: true })
        expect(
          db
            .select()
            .from(schema.mediaAssets)
            .all()
            .map(({ id }) => id),
        ).toEqual(["asset"])
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "deletes an account whose comment has replies and waits for the row to go",
    () =>
      Effect.gen(function* () {
        const { db, store, input } = yield* setup()
        db.insert(schema.user)
          .values(createUser({ id: "replier", email: "replier@example.com" }))
          .run()
        const post = createPost({ authorId: "replier" })
        db.insert(schema.posts).values(post).run()
        db.insert(schema.comments)
          .values([
            { id: "parent", postId: post.id, authorId: "test-user", content: "First" },
            {
              id: "reply",
              postId: post.id,
              authorId: "replier",
              parentId: "parent",
              content: "Reply",
            },
          ])
          .run()

        const stillExists = yield* confirmAccountDeleted(input).pipe(
          Effect.provideContext(store),
          Effect.flip,
        )
        expect(stillExists).toMatchObject({ _tag: "AccountStillExists" })
        db.delete(schema.user).where(eq(schema.user.id, "test-user")).run()

        expect(db.select().from(schema.comments).all()).toMatchObject([
          { id: "reply", parentId: null, content: "Reply" },
        ])
        const confirmed = yield* confirmAccountDeleted(input).pipe(Effect.provideContext(store))
        expect(confirmed).toEqual({ deleted: true })
        expect(
          db.select({ ownerId: schema.mediaAssets.ownerId }).from(schema.mediaAssets).get(),
        ).toEqual({ ownerId: null })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})

function workflowBinding(statuses: Record<string, string>) {
  const created: { id: string; params: AccountDeletionParams }[] = []
  const binding: AccountDeletionWorkflowBinding = {
    create: (options) => {
      if (statuses[options.id] !== undefined)
        return failedRequest(new Error("instance.already_exists"))
      statuses[options.id] = "queued"
      created.push(options)
      return Promise.resolve()
    },
    get: (id) =>
      Promise.resolve({ status: () => Promise.resolve({ status: statuses[id] ?? "unknown" }) }),
  }
  return { binding, created }
}

describe("starting account deletion", () => {
  effectTest("uses the stable instance for the first attempt", () =>
    Effect.gen(function* () {
      const { binding, created } = workflowBinding({})
      const params = { userId: "test-user", mediaIds: ["first"] }
      const id = yield* startAccountDeletion(binding, params)
      expect(id).toBe("account-delete-test-user")
      expect(created).toEqual([{ id: "account-delete-test-user", params }])
    }),
  )

  effectTest("leaves a running attempt alone", () =>
    Effect.gen(function* () {
      const { binding, created } = workflowBinding({ "account-delete-test-user": "waiting" })
      yield* startAccountDeletion(binding, { userId: "test-user", mediaIds: ["first"] })
      expect(created).toEqual([])
    }),
  )

  effectTest("purges uploads made after a stopped attempt", () =>
    Effect.gen(function* () {
      for (const status of ["errored", "terminated"]) {
        const { binding, created } = workflowBinding({ "account-delete-test-user": status })
        const params = { userId: "test-user", mediaIds: ["first", "uploaded-later"] }
        const id = yield* startAccountDeletion(binding, params)
        expect(id).toMatch(/^account-delete-test-user-[0-9a-f-]{36}$/u)
        expect(created).toEqual([{ id, params }])
      }
    }),
  )
})
