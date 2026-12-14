import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"

import type { D1DatabaseClient } from "@/db/d1-database"
import type { SqliteDatabaseClient } from "@/db/database"
import { databaseOperation } from "@/db/database-service"
import * as schema from "@/db/schema"
import {
  createUserSettingsRepository,
  type EmailPreferenceChangeSource,
} from "@/db/user-settings-repository"
import { verifyUnsubscribeToken } from "@/email/unsubscribe"

type PreferenceDatabase = D1DatabaseClient | SqliteDatabaseClient

class EmailPreferenceQueryError extends Schema.TaggedError<
  EmailPreferenceQueryError,
  { readonly brand: unique symbol }
>()("EmailPreferenceQueryError", { cause: Schema.Unknown, message: Schema.String }) {}

function repositoryQueryError(cause: unknown) {
  return EmailPreferenceQueryError.make({
    cause,
    message: cause instanceof Error ? cause.message : "The email preference could not be loaded.",
  })
}

function userExists(database: PreferenceDatabase, userId: string) {
  if ("batch" in database) {
    return databaseOperation("email-preferences.user-exists", () =>
      database
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(eq(schema.user.id, userId))
        .get(),
    ).pipe(
      Effect.mapBoth({
        onFailure: (error) => repositoryQueryError(error.cause),
        onSuccess: Boolean,
      }),
    )
  }
  return Effect.try({
    try: () =>
      database
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(eq(schema.user.id, userId))
        .get(),
    catch: repositoryQueryError,
  }).pipe(Effect.map(Boolean))
}

export const applyUnsubscribeToken = Effect.fn("EmailPreferences.applyUnsubscribeToken")(function* (
  database: PreferenceDatabase,
  token: string,
  verificationKeys: readonly [string, ...string[]],
  source: EmailPreferenceChangeSource,
) {
  const claims = yield* Effect.firstSuccessOf(
    verificationKeys.map((secret) => verifyUnsubscribeToken(token, secret)),
  )
  const recipientExists = yield* userExists(database, claims.userId)
  if (!recipientExists) return claims.preference

  const repository = createUserSettingsRepository(database)
  yield* repository.setNotificationPreference(claims.userId, claims.preference, false, source)
  return claims.preference
})
