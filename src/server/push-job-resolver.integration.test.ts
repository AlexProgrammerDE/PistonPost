import { describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"

import { createPost, createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { commentPushJob, replyPushJob, type PushDeliveryJob } from "@/push/jobs"
import { effectTest } from "@/tests/effect-test"
import { currentDate, utcDate } from "@/tests/test-time"

import { PushJobResolver, pushJobResolverLayer } from "./push-job-resolver"

const layer = pushJobResolverLayer.pipe(Layer.provideMerge(migratedTestDatabaseLayer))

const setup = Effect.gen(function* () {
  const database = yield* TestSqlite
  const now = (yield* currentDate).getTime()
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
      createdAt: utcDate(now),
      updatedAt: utcDate(now),
      expiresAt: utcDate(now + 60 * 60 * 1000),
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
        publishedAt: utcDate(now),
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
  const resolver = yield* PushJobResolver
  const resolve = (job: PushDeliveryJob) => resolver.resolve(job)
  const ban = (banExpires: Date | null) => {
    database
      .update(schema.user)
      .set({ banned: true, banExpires })
      .where(eq(schema.user.id, "commenter"))
      .run()
  }
  return { identity, resolve, ban }
})

describe("push job resolver", () => {
  effectTest(
    "delivers comment and reply pushes from an account in good standing",
    () =>
      Effect.gen(function* () {
        const { identity, resolve } = yield* setup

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
    { layer },
  )

  effectTest(
    "skips comment and reply pushes once the commenter is banned",
    () =>
      Effect.gen(function* () {
        const { identity, resolve, ban } = yield* setup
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
    { layer },
  )

  effectTest(
    "delivers again after the commenter's ban expires",
    () =>
      Effect.gen(function* () {
        const { identity, resolve, ban } = yield* setup
        const now = yield* currentDate
        ban(utcDate(now.getTime() - 60_000))

        const comment = yield* resolve(commentPushJob(identity, "comment"))
        expect(comment).toMatchObject({ _tag: "Ready" })
      }),
    { layer },
  )
})
