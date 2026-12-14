import { afterEach, describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"

import { createPost, createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "@/db/test-database"
import { commentPushJob, replyPushJob, type PushDeliveryJob } from "@/push/jobs"
import { effectTest } from "@/tests/effect-test"

import { PushJobResolver, pushJobResolverLayer } from "./push-job-resolver"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []

afterEach(() => {
  for (const database of databases.splice(0)) database.$client.close()
})

function setup() {
  const database = createMigratedTestDatabase()
  databases.push(database)
  const now = Date.now()
  database
    .insert(schema.user)
    .values([
      createUser({ id: "author", email: "author@example.com" }),
      createUser({ id: "commenter", email: "commenter@example.com" }),
    ])
    .run()
  database
    .insert(schema.session)
    .values({
      id: "author-session",
      userId: "author",
      token: "author-token",
      createdAt: new Date(now),
      updatedAt: new Date(now),
      expiresAt: new Date(now + 60 * 60 * 1000),
    })
    .run()
  database
    .insert(schema.pushSubscriptions)
    .values({
      id: "author-push",
      userId: "author",
      sessionId: "author-session",
      endpoint: "https://fcm.googleapis.com/fcm/send/author",
      endpointHash: "a".repeat(64),
      p256dh: "p".repeat(64),
      auth: "a".repeat(24),
    })
    .run()
  database
    .insert(schema.posts)
    .values(
      createPost({
        id: "post",
        authorId: "author",
        status: "published",
        publishedAt: new Date(now),
      }),
    )
    .run()
  database
    .insert(schema.comments)
    .values([
      { id: "parent", postId: "post", authorId: "author", content: "Parent" },
      { id: "comment", postId: "post", authorId: "commenter", content: "Comment" },
      {
        id: "reply",
        postId: "post",
        authorId: "commenter",
        parentId: "parent",
        content: "Reply",
      },
    ])
    .run()
  const identity = { recipientUserId: "author", subscriptionId: "author-push" }
  const resolve = (job: PushDeliveryJob) =>
    Effect.gen(function* () {
      const resolver = yield* PushJobResolver
      return yield* resolver.resolve(job)
    }).pipe(Effect.provide(pushJobResolverLayer.pipe(Layer.provide(testDatabaseLayer(database)))))
  const ban = (banExpires: Date | null) => {
    database
      .update(schema.user)
      .set({ banned: true, banExpires })
      .where(eq(schema.user.id, "commenter"))
      .run()
  }
  return { identity, resolve, ban }
}

describe("push job resolver", () => {
  effectTest("delivers comment and reply pushes from an account in good standing", () =>
    Effect.gen(function* () {
      const { identity, resolve } = setup()

      const comment = yield* resolve(commentPushJob(identity, "comment"))
      expect(comment).toMatchObject({
        _tag: "Ready",
        payload: { url: "/post/post#comment-comment" },
      })
      const reply = yield* resolve(replyPushJob(identity, "reply"))
      expect(reply).toMatchObject({
        _tag: "Ready",
        payload: { url: "/post/post#comment-reply" },
      })
    }),
  )

  effectTest("skips comment and reply pushes once the commenter is banned", () =>
    Effect.gen(function* () {
      const { identity, resolve, ban } = setup()
      ban(null)

      const comment = yield* resolve(commentPushJob(identity, "comment"))
      expect(comment).toEqual({
        _tag: "Skip",
        reason: "comment-unavailable",
      })
      const reply = yield* resolve(replyPushJob(identity, "reply"))
      expect(reply).toEqual({
        _tag: "Skip",
        reason: "comment-unavailable",
      })
    }),
  )

  effectTest("delivers again after the commenter's ban expires", () =>
    Effect.gen(function* () {
      const { identity, resolve, ban } = setup()
      ban(new Date(Date.now() - 60_000))

      const comment = yield* resolve(commentPushJob(identity, "comment"))
      expect(comment).toMatchObject({ _tag: "Ready" })
    }),
  )
})
