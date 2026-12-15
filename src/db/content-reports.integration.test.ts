import { Database } from "bun:sqlite"
import { describe, expect } from "bun:test"
import assert from "node:assert/strict"

import * as NodeServices from "@effect/platform-node/NodeServices"
import { eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { Effect, FileSystem, Path, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createUser } from "./factories"
import { contentReports, user } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

describe("content reports", () => {
  effectTest(
    "retains moderation evidence when the reporter account is deleted",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        const reporter = createUser({ id: "reporter" })
        database.insert(user).values(reporter).run()
        database
          .insert(contentReports)
          .values({
            id: "report-one",
            reporterId: reporter.id,
            targetType: "post",
            targetId: "post-one",
            reason: "spam",
          })
          .run()

        database
          .delete(user)
          .where(sql`true`)
          .run()

        expect(database.select().from(contentReports).get()?.reporterId).toBeNull()
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "enforces report details at the database boundary",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        expect(() => {
          database
            .insert(contentReports)
            .values({
              id: "invalid-report",
              targetType: "profile",
              targetId: "alex",
              reason: "other",
              details: "x".repeat(1001),
            })
            .run()
        }).toThrow()
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "keeps one open report per reporter and target, even when submissions race",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database
          .insert(user)
          .values(createUser({ id: "reporter" }))
          .run()
        const submit = (id: string) =>
          database
            .insert(contentReports)
            .values({
              id,
              reporterId: "reporter",
              targetType: "post",
              targetId: "post-one",
              reason: "spam",
            })
            .onConflictDoNothing()
            .returning({ id: contentReports.id })
            .all()

        expect(submit("first")).toEqual([{ id: "first" }])
        expect(submit("second")).toEqual([])

        database
          .update(contentReports)
          .set({ status: "dismissed" })
          .where(eq(contentReports.id, "first"))
          .run()
        expect(submit("after-review")).toEqual([{ id: "after-review" }])
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "keeps open reports whose reporter account was deleted",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        for (const id of ["orphan-one", "orphan-two"]) {
          database
            .insert(contentReports)
            .values({ id, targetType: "profile", targetId: "alex", reason: "other" })
            .run()
        }

        expect(database.select().from(contentReports).all()).toHaveLength(2)
      }),
    { layer: migratedTestDatabaseLayer },
  )
})

const migrationsFolder = new URL("../../drizzle", import.meta.url).pathname
const journalSchema = Schema.Struct({
  version: Schema.String,
  dialect: Schema.Literal("sqlite"),
  entries: Schema.Array(
    Schema.Struct({
      idx: Schema.Finite,
      version: Schema.String,
      when: Schema.Finite,
      tag: Schema.String,
      breakpoints: Schema.Boolean,
    }),
  ),
})
const journalJson = Schema.fromJsonString(journalSchema)
const reportRow = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  resolved_at: Schema.NullOr(Schema.Finite),
})

/** An in-memory SQLite client that closes when the test ends. */
const openSqliteClient = Effect.acquireRelease(
  Effect.sync(() => {
    const client = new Database(":memory:", { create: true, strict: true })
    client.run("PRAGMA foreign_keys = ON")
    return client
  }),
  (client) =>
    Effect.sync(() => {
      client.close()
    }),
)

describe("duplicate open report migration", () => {
  effectTest(
    "dismisses later duplicate open reports before adding the unique index",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const temporaryFolder = yield* fs.makeTempDirectoryScoped({
          prefix: "pistonpost-migrations-",
        })
        const client = yield* openSqliteClient
        yield* fs.copy(migrationsFolder, temporaryFolder)
        const journalPath = path.join(temporaryFolder, "meta", "_journal.json")
        const journalText = yield* fs.readFileString(journalPath)
        const journal = yield* Schema.decodeEffect(journalJson)(journalText)
        const dedupe = journal.entries.find(({ tag }) =>
          tag.endsWith("dismiss-duplicate-open-reports"),
        )
        assert.ok(dedupe, "The duplicate report migration is missing.")
        const earlierJournal = yield* Schema.encodeEffect(journalJson)({
          ...journal,
          entries: journal.entries.filter(({ idx }) => idx < dedupe.idx),
        })
        yield* fs.writeFileString(journalPath, earlierJournal)

        const database = drizzle(client)
        migrate(database, { migrationsFolder: temporaryFolder })
        client.run(
          `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
          VALUES ('reporter', 'Reporter', 'reporter@example.com', 1, 1, 1),
            ('other', 'Other', 'other@example.com', 1, 1, 1)`,
        )
        client.run(
          `INSERT INTO content_reports (id, reporter_id, target_type, target_id, reason, status, created_at, updated_at)
          VALUES ('kept', 'reporter', 'post', 'post-one', 'spam', 'open', 1, 1),
            ('duplicate-a', 'reporter', 'post', 'post-one', 'other', 'open', 2, 2),
            ('duplicate-b', 'reporter', 'post', 'post-one', 'spam', 'open', 3, 3),
            ('reviewed', 'reporter', 'post', 'post-one', 'spam', 'resolved', 0, 0),
            ('other-target', 'reporter', 'comment', 'post-one', 'spam', 'open', 2, 2),
            ('other-reporter', 'other', 'post', 'post-one', 'spam', 'open', 2, 2),
            ('orphan-one', NULL, 'post', 'post-one', 'spam', 'open', 1, 1),
            ('orphan-two', NULL, 'post', 'post-one', 'spam', 'open', 2, 2)`,
        )

        yield* fs.writeFileString(journalPath, journalText)
        migrate(database, { migrationsFolder: temporaryFolder })

        const rows = yield* Schema.decodeUnknownEffect(Schema.Array(reportRow))(
          client.query("SELECT id, status, resolved_at FROM content_reports ORDER BY id").all(),
        )
        expect(rows.map(({ id, status }) => [id, status])).toEqual([
          ["duplicate-a", "dismissed"],
          ["duplicate-b", "dismissed"],
          ["kept", "open"],
          ["orphan-one", "open"],
          ["orphan-two", "open"],
          ["other-reporter", "open"],
          ["other-target", "open"],
          ["reviewed", "resolved"],
        ])
        expect(rows.find(({ id }) => id === "duplicate-a")?.resolved_at).toBeGreaterThan(0)
        expect(() => {
          client.run(
            `INSERT INTO content_reports (id, reporter_id, target_type, target_id, reason)
            VALUES ('late', 'reporter', 'post', 'post-one', 'spam')`,
          )
        }).toThrow()
      }),
    { layer: NodeServices.layer },
  )
})
