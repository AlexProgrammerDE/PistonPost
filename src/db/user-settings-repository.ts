import { DateTime, Effect } from "effect"

import type { D1DatabaseClient } from "@/db/d1-database"
import { RepositoryError } from "@/domain/errors"
import type { EmailNotificationPreference, NotificationPreference } from "@/domain/validation"
import { randomUuid } from "@/lib/server-uuid"

import { batch, type Database, type DatabaseError, query } from "./database-service"
import * as schema from "./schema"

type UserSettingsInsert = typeof schema.userSettings.$inferInsert
export type EmailPreferenceChangeSource = "settings" | "email-link" | "one-click"
type NotificationPreferenceValues = Partial<
  Pick<
    UserSettingsInsert,
    | "commentNotifications"
    | "replyNotifications"
    | "productNotifications"
    | "commentPushNotifications"
    | "replyPushNotifications"
  >
>

function preferenceValues(
  preference: NotificationPreference,
  enabled: boolean,
): NotificationPreferenceValues {
  switch (preference) {
    case "comment-email": {
      return { commentNotifications: enabled }
    }
    case "reply-email": {
      return { replyNotifications: enabled }
    }
    case "product-email": {
      return { productNotifications: enabled }
    }
    case "comment-push": {
      return { commentPushNotifications: enabled }
    }
    case "reply-push": {
      return { replyPushNotifications: enabled }
    }
  }
  const exhaustivePreference: never = preference
  return exhaustivePreference
}

function repositoryError(cause: unknown) {
  return RepositoryError.make({
    operation: "userSettings.setNotificationPreference",
    message: cause instanceof Error ? cause.message : "The database operation failed.",
  })
}

function isEmailPreference(
  preference: NotificationPreference,
): preference is EmailNotificationPreference {
  return preference.endsWith("-email")
}

/** Settings writes on the current `Database` session. */
export const userSettingsRepository = {
  setNotificationPreference: Effect.fn("UserSettingsRepository.setNotificationPreference")(
    function* (
      userId: string,
      preference: NotificationPreference,
      enabled: boolean,
      source: EmailPreferenceChangeSource = "settings",
    ) {
      const values = preferenceValues(preference, enabled)
      const updatedAt = yield* DateTime.nowAsDate
      const change = isEmailPreference(preference)
        ? { id: yield* randomUuid, userId, preference, enabled, source }
        : null
      const updatePreference = (database: D1DatabaseClient) =>
        database
          .insert(schema.userSettings)
          .values({ userId, ...values })
          .onConflictDoUpdate({
            target: schema.userSettings.userId,
            set: { ...values, updatedAt },
          })
      // The preference and its change record commit together.
      const write: Effect.Effect<unknown, DatabaseError, Database> = change
        ? batch("userSettings.setNotificationPreference", (database) => [
            updatePreference(database),
            database.insert(schema.emailPreferenceChanges).values(change),
          ])
        : query("userSettings.setNotificationPreference", updatePreference)
      yield* Effect.mapError(write, (error) => repositoryError(error.cause))
    },
  ),
}
