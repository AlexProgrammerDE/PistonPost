import { describe, expect, test } from "bun:test"

import { eq } from "drizzle-orm"
import { DateTime, Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { bannedAccount, isBannedUser } from "./account-ban"
import { createUser } from "./factories"
import { user } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

const now = utcDate("2026-11-16T12:00:00Z")

const banStates = [
  { id: "permanent", banned: true, banExpires: null, expected: true },
  { id: "future", banned: true, banExpires: utcDate("2026-11-17T00:00:00Z"), expected: true },
  { id: "expired", banned: true, banExpires: utcDate("2026-11-15T00:00:00Z"), expected: false },
  { id: "expires-now", banned: true, banExpires: now, expected: false },
  { id: "unbanned", banned: false, banExpires: null, expected: false },
  { id: "unset", banned: null, banExpires: null, expected: false },
] as const

describe("account ban rule", () => {
  test("applies a permanent ban and a ban that has not expired", () => {
    expect(isBannedUser({ banned: true, banExpires: null }, now)).toBeTrue()
    expect(
      isBannedUser({ banned: true, banExpires: utcDate("2026-11-17T00:00:00Z") }, now),
    ).toBeTrue()
  })

  test("ignores an expired ban and an unbanned user", () => {
    expect(
      isBannedUser({ banned: true, banExpires: utcDate("2026-11-15T00:00:00Z") }, now),
    ).toBeFalse()
    expect(isBannedUser({ banned: false, banExpires: null }, now)).toBeFalse()
    expect(isBannedUser({ banned: null }, now)).toBeFalse()
  })

  effectTest(
    "the SQL condition agrees with the runtime rule",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database
          .insert(user)
          .values(
            banStates.map((state) =>
              createUser({
                id: state.id,
                email: `${state.id}@example.com`,
                banned: state.banned,
                banExpires: state.banExpires,
              }),
            ),
          )
          .run()

        for (const state of banStates) {
          const row = database
            .select({ banned: bannedAccount(user.id, now) })
            .from(user)
            .where(eq(user.id, state.id))
            .get()
          expect({ id: state.id, banned: row?.banned }).toEqual({
            id: state.id,
            banned: state.expected,
          })
          expect(isBannedUser(state, now)).toBe(state.expected)
        }
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "without a time, the SQL condition compares against the database clock",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        const currentTime = yield* DateTime.now
        const accounts = [
          {
            id: "ends-soon",
            banExpires: currentTime.pipe(DateTime.add({ minutes: 1 }), DateTime.toDateUtc),
            expected: true,
          },
          {
            id: "ended",
            banExpires: currentTime.pipe(DateTime.subtract({ minutes: 1 }), DateTime.toDateUtc),
            expected: false,
          },
        ]
        database
          .insert(user)
          .values(
            accounts.map((account) =>
              createUser({
                id: account.id,
                email: `${account.id}@example.com`,
                banned: true,
                banExpires: account.banExpires,
              }),
            ),
          )
          .run()

        for (const account of accounts) {
          const row = database
            .select({ banned: bannedAccount(user.id) })
            .from(user)
            .where(eq(user.id, account.id))
            .get()
          expect(row?.banned).toBe(account.expected)
        }
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
