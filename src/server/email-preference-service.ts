import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"

import { query } from "@/db/database-service"
import * as schema from "@/db/schema"
import {
  type EmailPreferenceChangeSource,
  userSettingsRepository,
} from "@/db/user-settings-repository"
import { verifyUnsubscribeToken } from "@/email/unsubscribe"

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

function userExists(userId: string) {
  return query("email-preferences.user-exists", (database) =>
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

export const applyUnsubscribeToken = Effect.fn("EmailPreferences.applyUnsubscribeToken")(function* (
  token: string,
  verificationKeys: readonly [string, ...string[]],
  source: EmailPreferenceChangeSource,
) {
  const claims = yield* Effect.firstSuccessOf(
    verificationKeys.map((secret) => verifyUnsubscribeToken(token, secret)),
  )
  const recipientExists = yield* userExists(claims.userId)
  if (!recipientExists) return claims.preference

  yield* userSettingsRepository.setNotificationPreference(
    claims.userId,
    claims.preference,
    false,
    source,
  )
  return claims.preference
})
