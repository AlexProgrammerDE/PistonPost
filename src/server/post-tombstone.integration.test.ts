import { afterEach, describe, expect, it } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect, Record as EffectRecord } from "effect"

import { createPost, createUser } from "@/db/factories"
import { getPublishedPostRead } from "@/db/public-read-model"
import { auditEvents, posts, profiles, user } from "@/db/schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "@/db/test-database"
import { effectTest, runEffectTest } from "@/tests/effect-test"

import { findModeratedPostTombstone } from "./post-tombstone"
import { requestActor } from "./request-session"

let close: (() => void) | undefined

afterEach(() => {
  close?.()
  close = undefined
})

const now = new Date("2026-11-20T12:00:00.000Z")
const publishedAt = new Date("2026-11-01T00:00:00.000Z")

function seedDatabase() {
  const database = createMigratedTestDatabase()
  close = () => {
    database.$client.close()
  }
  database
    .insert(user)
    .values([
      createUser({ id: "owner", email: "owner@example.com", name: "Owner" }),
      createUser({ id: "other", email: "other@example.com", name: "Other" }),
      createUser({ id: "admin", email: "admin@example.com", name: "Admin", role: "admin" }),
    ])
    .run()
  database
    .insert(profiles)
    .values([
      { userId: "owner", username: "Owner", normalizedUsername: "owner" },
      { userId: "other", username: "other", normalizedUsername: "other" },
      { userId: "admin", username: "admin", normalizedUsername: "admin" },
    ])
    .run()
  database
    .insert(posts)
    .values([
      createPost({ id: "public", authorId: "owner", status: "published", publishedAt }),
      createPost({
        id: "unlisted",
        authorId: "owner",
        status: "published",
        visibility: "unlisted",
        publishedAt,
      }),
      createPost({ id: "draft", authorId: "owner", status: "draft" }),
      createPost({
        id: "deleted",
        authorId: "owner",
        status: "deleted",
        publishedAt,
        deletedAt: publishedAt,
      }),
      createPost({
        id: "moderated",
        authorId: "owner",
        type: "images",
        title: "Weekend dump",
        status: "moderated",
        publishedAt,
        moderationReason: "Spam links in every caption",
        updatedAt: new Date("2026-11-19T00:00:00.000Z"),
      }),
    ])
    .run()
  database
    .insert(auditEvents)
    .values([
      {
        id: "hide-1",
        actorId: "admin",
        action: "post.hide",
        entityType: "post",
        entityId: "moderated",
        createdAt: new Date("2026-11-10T00:00:00.000Z"),
      },
      {
        id: "restore-1",
        actorId: "admin",
        action: "post.restore",
        entityType: "post",
        entityId: "moderated",
        createdAt: new Date("2026-11-11T00:00:00.000Z"),
      },
      {
        id: "hide-2",
        actorId: "admin",
        action: "post.hide",
        entityType: "post",
        entityId: "moderated",
        createdAt: new Date("2026-11-12T00:00:00.000Z"),
      },
    ])
    .run()
  return database
}

type TestDatabase = ReturnType<typeof seedDatabase>

const viewers = {
  anonymous: null,
  owner: { id: "owner", role: "user", banned: false },
  admin: { id: "admin", role: "admin", banned: false },
  other: { id: "other", role: "user", banned: false },
} as const

/** What each viewer gets on the post page: the post, a tombstone, or not found. */
type PageResult = "post" | "tombstone" | "not-found"

function postPageResults(database: TestDatabase, postId: string) {
  return Effect.gen(function* () {
    const results: Partial<Record<keyof typeof viewers, PageResult>> = {}
    for (const name of EffectRecord.keys(viewers)) {
      const viewer = viewers[name]
      // The post page loads the shared post first and asks for a tombstone only when it is missing.
      const post = yield* getPublishedPostRead(postId).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      const tombstone = post
        ? null
        : yield* findModeratedPostTombstone(requestActor(viewer, now), postId, now).pipe(
            Effect.provide(testDatabaseLayer(database)),
          )
      results[name] = post ? "post" : tombstone ? "tombstone" : "not-found"
    }
    return results
  })
}

describe("post page visibility", () => {
  it.each([
    ["public", { anonymous: "post", owner: "post", admin: "post", other: "post" }],
    ["unlisted", { anonymous: "post", owner: "post", admin: "post", other: "post" }],
    [
      "draft",
      { anonymous: "not-found", owner: "not-found", admin: "not-found", other: "not-found" },
    ],
    [
      "deleted",
      { anonymous: "not-found", owner: "not-found", admin: "not-found", other: "not-found" },
    ],
    [
      "moderated",
      { anonymous: "not-found", owner: "tombstone", admin: "tombstone", other: "not-found" },
    ],
    [
      "missing",
      { anonymous: "not-found", owner: "not-found", admin: "not-found", other: "not-found" },
    ],
  ] as const)("resolves a %s post for each viewer", (postId, expected) =>
    runEffectTest(() =>
      Effect.gen(function* () {
        const database = seedDatabase()
        const results = yield* postPageResults(database, postId)
        expect(results).toEqual(expected)
      }),
    ),
  )

  effectTest("tells the owner and an administrator what was hidden, when, and why", () =>
    Effect.gen(function* () {
      const database = seedDatabase()
      const owner = yield* findModeratedPostTombstone(
        requestActor(viewers.owner, now),
        "moderated",
        now,
      ).pipe(Effect.provide(testDatabaseLayer(database)))
      const admin = yield* findModeratedPostTombstone(
        requestActor(viewers.admin, now),
        "moderated",
        now,
      ).pipe(Effect.provide(testDatabaseLayer(database)))
      const expected = {
        kind: "moderated" as const,
        id: "moderated",
        type: "images" as const,
        title: "Weekend dump",
        moderationReason: "Spam links in every caption",
        // The latest hide, not the post's update time, which an edit can move.
        hiddenAt: new Date("2026-11-12T00:00:00.000Z"),
        author: { name: "Owner", username: "Owner", normalizedUsername: "owner" },
      }
      expect(owner).toEqual({ ...expected, viewer: "owner" })
      expect(admin).toEqual({ ...expected, viewer: "admin" })
    }),
  )

  effectTest("leaves the hide time empty when the audit log has no hide event", () =>
    Effect.gen(function* () {
      const database = seedDatabase()
      database.delete(auditEvents).where(eq(auditEvents.entityId, "moderated")).run()
      const tombstone = yield* findModeratedPostTombstone(
        requestActor(viewers.owner, now),
        "moderated",
        now,
      ).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(tombstone?.hiddenAt).toBeNull()
    }),
  )

  effectTest("treats a banned administrator and a banned owner as strangers", () =>
    Effect.gen(function* () {
      const database = seedDatabase()
      const banExpires = new Date("2026-12-01T00:00:00.000Z")
      for (const viewer of [
        { ...viewers.admin, banned: true, banExpires },
        { ...viewers.owner, banned: true, banExpires: null },
      ]) {
        const tombstone = yield* findModeratedPostTombstone(
          requestActor(viewer, now),
          "moderated",
          now,
        ).pipe(Effect.provide(testDatabaseLayer(database)))
        expect(tombstone).toBeNull()
      }
      const expiredBan = { ...viewers.admin, banned: true, banExpires: publishedAt }
      const tombstone = yield* findModeratedPostTombstone(
        requestActor(expiredBan, now),
        "moderated",
        now,
      ).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(tombstone).not.toBeNull()
    }),
  )

  effectTest(
    "keeps a banned author's published post hidden but shows administrators its tombstone",
    () =>
      Effect.gen(function* () {
        const database = seedDatabase()
        database
          .update(user)
          .set({ banned: true, banExpires: null })
          .where(eq(user.id, "owner"))
          .run()
        const publicResults = yield* postPageResults(database, "public")
        expect(publicResults).toEqual({
          anonymous: "not-found",
          owner: "not-found",
          admin: "not-found",
          other: "not-found",
        })
        const moderatedResults = yield* postPageResults(database, "moderated")
        expect(moderatedResults.admin).toBe("tombstone")
      }),
  )
})
