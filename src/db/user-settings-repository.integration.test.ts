import { describe, expect } from "bun:test"

import { sql } from "drizzle-orm"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createUser } from "./factories"
import { emailPreferenceChanges, user, userSettings } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"
import { userSettingsRepository } from "./user-settings-repository"

describe("user settings repository", () => {
  effectTest(
    "updates notification preferences independently",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database.insert(user).values(createUser()).run()
        database
          .insert(userSettings)
          .values({
            userId: "test-user",
            commentNotifications: true,
            replyNotifications: false,
            productNotifications: false,
          })
          .run()
        const repository = userSettingsRepository

        yield* Effect.all(
          [
            repository.setNotificationPreference("test-user", "comment-email", false),
            repository.setNotificationPreference("test-user", "product-email", true),
          ],
          { concurrency: "unbounded" },
        )

        expect(database.select().from(userSettings).get()).toMatchObject({
          commentNotifications: false,
          replyNotifications: false,
          productNotifications: true,
          commentPushNotifications: true,
          replyPushNotifications: true,
        })
        expect(
          database
            .select({
              userId: emailPreferenceChanges.userId,
              preference: emailPreferenceChanges.preference,
              enabled: emailPreferenceChanges.enabled,
              source: emailPreferenceChanges.source,
            })
            .from(emailPreferenceChanges)
            .all(),
        ).toEqual([
          { userId: "test-user", preference: "comment-email", enabled: false, source: "settings" },
          { userId: "test-user", preference: "product-email", enabled: true, source: "settings" },
        ])
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "records the source for an email-link opt-out but not for push changes",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database.insert(user).values(createUser()).run()
        const repository = userSettingsRepository

        yield* repository.setNotificationPreference("test-user", "reply-email", false, "email-link")
        yield* repository.setNotificationPreference("test-user", "reply-push", false, "settings")

        expect(
          database
            .select({
              preference: emailPreferenceChanges.preference,
              enabled: emailPreferenceChanges.enabled,
              source: emailPreferenceChanges.source,
            })
            .from(emailPreferenceChanges)
            .all(),
        ).toEqual([{ preference: "reply-email", enabled: false, source: "email-link" }])

        database
          .delete(user)
          .where(sql`true`)
          .run()
        expect(database.select().from(emailPreferenceChanges).all()).toHaveLength(0)
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
