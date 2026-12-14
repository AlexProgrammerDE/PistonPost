import { and, eq, inArray, ne } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { DateTime, Effect } from "effect"

import { databaseOperation } from "@/db/database-service"
import * as schema from "@/db/schema"
import { isValidUsername, MAX_USERNAME_LENGTH } from "@/domain/validation"
import { randomUuid } from "@/lib/server-uuid"
import { OperationError } from "@/server/operation"

type ProfileDatabase = BaseSQLiteDatabase<"sync" | "async", unknown, typeof schema>

type NewProfileUser = {
  readonly id: string
  readonly email: string
  readonly username?: string | null
  readonly displayUsername?: string | null
}

const FALLBACK_USERNAME = "user"
const SUFFIX_LENGTH = 6
const SUFFIX_CANDIDATES = 5

/** Better Auth stores `user.username` lowercase. Profiles use the same key. */
function normalizeUsername(username: string) {
  return username.toLocaleLowerCase("en-US")
}

/** Turn an email local part into a username that passes `usernameSchema`. */
function usernameFromEmail(email: string) {
  const localPart = email.split("@", 1)[0] ?? ""
  const sanitized = localPart
    .replaceAll(/[^A-Za-z0-9._~-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, MAX_USERNAME_LENGTH)
  return isValidUsername(sanitized) ? sanitized : FALLBACK_USERNAME
}

function withRandomSuffix(base: string) {
  return Effect.map(randomUuid, (uuid) => {
    const suffix = uuid.replaceAll("-", "").slice(0, SUFFIX_LENGTH)
    return `${base.slice(0, MAX_USERNAME_LENGTH - SUFFIX_LENGTH - 1)}-${suffix}`
  })
}

/** Find a profile other than `exceptUserId` that already owns this username. */
export const findUsernameOwner = Effect.fn("Profile.findUsernameOwner")(function* (
  database: ProfileDatabase,
  username: string,
  exceptUserId?: string,
) {
  const normalizedUsername = normalizeUsername(username)
  const row = yield* databaseOperation("auth.username-owner", () =>
    database
      .select({ userId: schema.profiles.userId })
      .from(schema.profiles)
      .where(
        exceptUserId === undefined
          ? eq(schema.profiles.normalizedUsername, normalizedUsername)
          : and(
              eq(schema.profiles.normalizedUsername, normalizedUsername),
              ne(schema.profiles.userId, exceptUserId),
            ),
      )
      .get(),
  )
  return row?.userId
})

function preferredUsername(user: NewProfileUser) {
  for (const candidate of [user.displayUsername, user.username]) {
    if (typeof candidate === "string" && isValidUsername(candidate)) return candidate
  }
  return usernameFromEmail(user.email)
}

const INITIALIZE = "auth.initialize-profile"

/**
 * Create the profile and settings rows for a new account.
 *
 * Only an existing profile for the same user is ignored. A username that
 * another profile owns gets a random suffix, so every account has a profile.
 */
export const initializeUserProfile = Effect.fn("Profile.initialize")(function* (
  database: ProfileDatabase,
  user: NewProfileUser,
) {
  const existing = yield* databaseOperation(INITIALIZE, () =>
    database
      .select({ userId: schema.profiles.userId })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, user.id))
      .get(),
  )

  if (!existing) {
    const base = preferredUsername(user)
    const suffixed = yield* Effect.replicateEffect(withRandomSuffix(base), SUFFIX_CANDIDATES)
    const candidates = [base, ...suffixed]
    const taken = yield* databaseOperation(INITIALIZE, () =>
      database
        .select({ normalizedUsername: schema.profiles.normalizedUsername })
        .from(schema.profiles)
        .where(
          inArray(
            schema.profiles.normalizedUsername,
            candidates.map((candidate) => normalizeUsername(candidate)),
          ),
        )
        .all(),
    )
    const takenNames = new Set(taken.map(({ normalizedUsername }) => normalizedUsername))
    const username = candidates.find((candidate) => !takenNames.has(normalizeUsername(candidate)))
    if (username === undefined) {
      return yield* OperationError.make({
        operation: INITIALIZE,
        cause: "No free username was found for the new profile.",
      })
    }

    yield* databaseOperation(INITIALIZE, () =>
      database
        .insert(schema.profiles)
        .values({ userId: user.id, username, normalizedUsername: normalizeUsername(username) })
        .onConflictDoNothing({ target: schema.profiles.userId }),
    )
  }

  yield* databaseOperation(INITIALIZE, () =>
    database
      .insert(schema.userSettings)
      .values({ userId: user.id })
      .onConflictDoNothing({ target: schema.userSettings.userId }),
  )
  return undefined
})

/** Keep the profile username in step with a Better Auth username change. */
export const syncProfileUsername = Effect.fn("Profile.syncUsername")(function* (
  database: ProfileDatabase,
  user: {
    readonly id: string
    readonly username: string
    readonly displayUsername?: string | null
  },
) {
  const displayUsername =
    typeof user.displayUsername === "string" &&
    normalizeUsername(user.displayUsername) === normalizeUsername(user.username)
      ? user.displayUsername
      : user.username
  const normalizedUsername = normalizeUsername(user.username)
  const updatedAt = yield* DateTime.nowAsDate

  yield* databaseOperation("auth.sync-profile-username", () =>
    database
      .update(schema.profiles)
      .set({ username: displayUsername, normalizedUsername, updatedAt })
      .where(
        and(
          eq(schema.profiles.userId, user.id),
          // Skip the write when nothing changed. Every user update runs this hook.
          ne(schema.profiles.username, displayUsername),
        ),
      ),
  )
})
