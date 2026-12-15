import { describe, expect } from "bun:test"

import { sql } from "drizzle-orm"
import { Effect } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"
import { currentDate, utcDate } from "@/tests/test-time"

import { listActivePushSubscriptionIds } from "./push-subscription-queries"

function createSession(id: string, userId: string) {
  const now = utcDate("2026-07-21T12:00:00.000Z")
  return {
    id,
    userId,
    token: `token-${id}`,
    createdAt: now,
    updatedAt: now,
    expiresAt: utcDate("2026-07-28T12:00:00.000Z"),
  }
}

function createSubscription(id: string, userId: string, sessionId: string, endpointHash: string) {
  return {
    id,
    userId,
    sessionId,
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    endpointHash,
    p256dh: "p".repeat(64),
    auth: "a".repeat(24),
  }
}

describe("push subscription storage", () => {
  effectTest(
    "lists only subscriptions backed by an active session",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        const now = (yield* currentDate).getTime()
        database.insert(schema.user).values(createUser()).run()
        database
          .insert(schema.session)
          .values([
            {
              ...createSession("active-session", "test-user"),
              expiresAt: utcDate(now + 60_000),
            },
            {
              ...createSession("expired-session", "test-user"),
              expiresAt: utcDate(now - 60_000),
            },
          ])
          .run()
        database
          .insert(schema.pushSubscriptions)
          .values([
            createSubscription("active", "test-user", "active-session", "a".repeat(64)),
            {
              ...createSubscription("disabled", "test-user", "active-session", "b".repeat(64)),
              disabledAt: utcDate(now),
            },
            {
              ...createSubscription("expired", "test-user", "active-session", "c".repeat(64)),
              expirationTime: utcDate(now - 60_000),
            },
            createSubscription("revoked", "test-user", "expired-session", "d".repeat(64)),
          ])
          .run()

        const subscriptionIds = yield* listActivePushSubscriptionIds("test-user")
        expect(subscriptionIds).toEqual([{ subscriptionId: "active" }])
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "removes a browser capability when its auth session is revoked",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database.insert(schema.user).values(createUser()).run()
        database.insert(schema.session).values(createSession("session", "test-user")).run()
        database
          .insert(schema.pushSubscriptions)
          .values(createSubscription("push", "test-user", "session", "a".repeat(64)))
          .run()

        database
          .delete(schema.session)
          .where(sql`true`)
          .run()

        expect(database.select().from(schema.pushSubscriptions).all()).toHaveLength(0)
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "keeps one owner for an endpoint capability",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database
          .insert(schema.user)
          .values([
            createUser({ id: "first", email: "first@example.com" }),
            createUser({ id: "second", email: "second@example.com" }),
          ])
          .run()
        database
          .insert(schema.session)
          .values([
            createSession("first-session", "first"),
            createSession("second-session", "second"),
          ])
          .run()
        const endpointHash = "b".repeat(64)
        database
          .insert(schema.pushSubscriptions)
          .values(createSubscription("first-push", "first", "first-session", endpointHash))
          .run()

        expect(() => {
          database
            .insert(schema.pushSubscriptions)
            .values(createSubscription("second-push", "second", "second-session", endpointHash))
            .run()
        }).toThrow()
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "defaults comment and reply push preferences on",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database.insert(schema.user).values(createUser()).run()
        database.insert(schema.userSettings).values({ userId: "test-user" }).run()

        expect(database.select().from(schema.userSettings).get()).toMatchObject({
          commentPushNotifications: true,
          replyPushNotifications: true,
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
