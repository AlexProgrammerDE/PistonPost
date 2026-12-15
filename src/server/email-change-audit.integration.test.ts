import { describe, expect } from "bun:test"

import { Effect, Record } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import {
  EMAIL_CHANGE_AUDIT_ACTION,
  PREVIOUS_EMAIL_RETENTION_MS,
  redactExpiredPreviousEmails,
} from "./email-change-audit"

const now = Date.parse("2026-03-01T00:00:00.000Z")

function event(id: string, action: string, age: number) {
  return {
    id,
    actorId: "user",
    action,
    entityType: "user",
    entityId: "user",
    metadata: { previousEmail: "old@example.com", source: "test" },
    createdAt: utcDate(now - age),
  }
}

describe("email change audit retention", () => {
  effectTest(
    "removes previous addresses only from email changes past the retention window",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database
          .insert(schema.user)
          .values(createUser({ id: "user" }))
          .run()
        database
          .insert(schema.auditEvents)
          .values([
            event("expired", EMAIL_CHANGE_AUDIT_ACTION, PREVIOUS_EMAIL_RETENTION_MS + 1),
            event("recent", EMAIL_CHANGE_AUDIT_ACTION, PREVIOUS_EMAIL_RETENTION_MS - 1),
            event("other-action", "auth.password-changed", PREVIOUS_EMAIL_RETENTION_MS + 1),
          ])
          .run()

        yield* Effect.promise(() => redactExpiredPreviousEmails(database, now))

        const metadata = Record.fromEntries(
          database
            .select({ id: schema.auditEvents.id, metadata: schema.auditEvents.metadata })
            .from(schema.auditEvents)
            .all()
            .map((row) => [row.id, row.metadata]),
        )
        expect(metadata).toEqual({
          expired: { source: "test" },
          recent: { previousEmail: "old@example.com", source: "test" },
          "other-action": { previousEmail: "old@example.com", source: "test" },
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
