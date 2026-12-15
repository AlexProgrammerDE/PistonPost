import { describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"

import { createPost, createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import {
  commentEmailJob,
  replyEmailJob,
  securityEmailJob,
  type EmailDeliveryJob,
} from "@/email/jobs"
import { effectTest } from "@/tests/effect-test"
import { currentDate, utcDate } from "@/tests/test-time"

import { EmailJobResolver, emailJobResolverLayer } from "./email-job-resolver"

const layer = emailJobResolverLayer({
  baseURL: "https://pistonpost.test",
  unsubscribeSecret: Effect.succeed("test-unsubscribe-secret-with-enough-length"),
}).pipe(Layer.provideMerge(migratedTestDatabaseLayer))

const setup = Effect.gen(function* () {
  const database = yield* TestSqlite
  const now = yield* currentDate
  database
    .insert(schema.user)
    .values([
      createUser({ id: "author", email: "author@example.com" }),
      createUser({ id: "commenter", email: "commenter@example.com" }),
    ])
    .run()
  database
    .insert(schema.posts)
    .values(
      createPost({
        id: "post",
        authorId: "author",
        status: "published",
        publishedAt: now,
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
  const resolver = yield* EmailJobResolver
  const resolve = (job: EmailDeliveryJob) => resolver.resolve(job)
  const ban = (banExpires: Date | null) => {
    database
      .update(schema.user)
      .set({ banned: true, banExpires })
      .where(eq(schema.user.id, "commenter"))
      .run()
  }
  return { database, resolve, ban }
})

/** Records an email change the way the auth route does after Better Auth swapped the address. */
function changeEmail(database: TestSqlite["Service"], metadata: Record<string, string>) {
  database
    .update(schema.user)
    .set({ email: "new-author@example.com" })
    .where(eq(schema.user.id, "author"))
    .run()
  database
    .insert(schema.auditEvents)
    .values({
      id: "email-change",
      actorId: "author",
      action: "auth.email-change-requested",
      entityType: "user",
      entityId: "author",
      metadata,
    })
    .run()
}

describe("email job resolver", () => {
  effectTest(
    "sends comment and reply emails from an account in good standing",
    () =>
      Effect.gen(function* () {
        const { resolve } = yield* setup

        const comment = yield* resolve(commentEmailJob("author", "comment"))
        expect(comment).toMatchObject({
          _tag: "Ready",
          to: "author@example.com",
        })
        const reply = yield* resolve(replyEmailJob("author", "reply"))
        expect(reply).toMatchObject({
          _tag: "Ready",
          to: "author@example.com",
        })
      }),
    { layer },
  )

  effectTest(
    "skips comment and reply emails once the commenter is banned",
    () =>
      Effect.gen(function* () {
        const { resolve, ban } = yield* setup
        ban(null)

        const comment = yield* resolve(commentEmailJob("author", "comment"))
        expect(comment).toEqual({
          _tag: "Skip",
          reason: "content-unavailable",
        })
        const reply = yield* resolve(replyEmailJob("author", "reply"))
        expect(reply).toEqual({
          _tag: "Skip",
          reason: "content-unavailable",
        })
      }),
    { layer },
  )

  effectTest(
    "sends again after the commenter's ban expires",
    () =>
      Effect.gen(function* () {
        const { resolve, ban } = yield* setup
        const now = yield* currentDate
        ban(utcDate(now.getTime() - 60_000))

        const comment = yield* resolve(commentEmailJob("author", "comment"))
        expect(comment).toMatchObject({ _tag: "Ready" })
      }),
    { layer },
  )

  effectTest(
    "warns the replaced address and confirms the new address after an email change",
    () =>
      Effect.gen(function* () {
        const { database, resolve } = yield* setup
        changeEmail(database, { previousEmail: "author@example.com" })

        const previous = yield* resolve(
          securityEmailJob("author", "email-change", "previous-email"),
        )
        const current = yield* resolve(securityEmailJob("author", "email-change"))

        expect(previous).toMatchObject({
          _tag: "Ready",
          to: "author@example.com",
          channel: "authentication",
          content: { template: "email-changed", heading: "Your email address changed" },
        })
        expect(current).toMatchObject({
          _tag: "Ready",
          to: "new-author@example.com",
          content: { template: "email-changed", heading: "This is now your PistonPost email" },
        })
      }),
    { layer },
  )

  effectTest(
    "skips the previous-address warning once maintenance removed the address",
    () =>
      Effect.gen(function* () {
        const { database, resolve } = yield* setup
        changeEmail(database, {})

        const previous = yield* resolve(
          securityEmailJob("author", "email-change", "previous-email"),
        )
        expect(previous).toEqual({
          _tag: "Skip",
          reason: "previous-email-unavailable",
        })
      }),
    { layer },
  )

  effectTest(
    "skips the previous-address warning when the account switched back to that address",
    () =>
      Effect.gen(function* () {
        const { database, resolve } = yield* setup
        changeEmail(database, { previousEmail: "NEW-author@example.com" })

        const previous = yield* resolve(
          securityEmailJob("author", "email-change", "previous-email"),
        )
        expect(previous).toEqual({
          _tag: "Skip",
          reason: "previous-email-in-use",
        })
      }),
    { layer },
  )
})
