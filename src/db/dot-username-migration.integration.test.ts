import { Database } from "bun:sqlite"
import { describe, expect } from "bun:test"
import assert from "node:assert/strict"

import * as NodeServices from "@effect/platform-node/NodeServices"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { Effect, FileSystem, Path, Schema } from "effect"

import { isValidUsername } from "@/domain/validation"
import { effectTest } from "@/tests/effect-test"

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

const renamedRow = Schema.Struct({
  user_id: Schema.String,
  username: Schema.String,
  normalized_username: Schema.String,
  user_username: Schema.NullOr(Schema.String),
  display_username: Schema.NullOr(Schema.String),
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

describe("dot-only username migration", () => {
  effectTest(
    "renames dot-only usernames in profiles and users and leaves other names alone",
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
        const journal = yield* Schema.decodeEffect(journalJson)(journalText, {
          errors: "all",
        })
        const renameMigration = journal.entries.find(({ tag }) =>
          tag.endsWith("rename-dot-only-usernames"),
        )
        assert.ok(renameMigration, "The dot-only username migration is missing.")
        // Seed the schema production has before the rename runs.
        const earlierJournal = yield* Schema.encodeEffect(journalJson)({
          ...journal,
          entries: journal.entries.filter(({ idx }) => idx < renameMigration.idx),
        })
        yield* fs.writeFileString(journalPath, earlierJournal)

        const database = drizzle(client)
        migrate(database, { migrationsFolder: temporaryFolder })
        client.run(
          `INSERT INTO user (id, name, email, email_verified, username, display_username, created_at, updated_at)
          VALUES ('dot', 'Dot', 'dot@example.com', 1, '.', '.', 1, 1),
            ('dots', 'Dots', 'dots@example.com', 1, '..', '..', 1, 1),
            ('alice', 'Alice', 'alice@example.com', 1, 'alice', 'Alice', 1, 1)`,
        )
        client.run(
          `INSERT INTO profiles (user_id, username, normalized_username, created_at, updated_at)
          VALUES ('dot', '.', '.', 1, 1), ('dots', '..', '..', 1, 1), ('alice', 'Alice', 'alice', 1, 1)`,
        )

        yield* fs.writeFileString(journalPath, journalText)
        migrate(database, { migrationsFolder: temporaryFolder })

        const rows = yield* Schema.decodeUnknownEffect(Schema.Array(renamedRow))(
          client
            .query(
              `SELECT profiles.user_id, profiles.username, profiles.normalized_username,
                user.username AS user_username, user.display_username
              FROM profiles JOIN user ON user.id = profiles.user_id
              ORDER BY profiles.user_id`,
            )
            .all(),
        )

        const [alice, dot, dots] = rows
        expect(alice).toEqual({
          user_id: "alice",
          username: "Alice",
          normalized_username: "alice",
          user_username: "alice",
          display_username: "Alice",
        })
        for (const renamed of [dot, dots]) {
          expect(renamed?.username).toMatch(/^user-[0-9a-f]{8}$/u)
          expect(isValidUsername(renamed?.username ?? "")).toBe(true)
          expect(renamed?.normalized_username).toBe(renamed?.username)
          expect(renamed?.user_username).toBe(renamed?.username)
          expect(renamed?.display_username).toBe(renamed?.username)
        }
        expect(dot?.username).not.toBe(dots?.username)
        expect(
          client
            .query("SELECT name FROM sqlite_master WHERE name = '__dot_username_renames'")
            .all(),
        ).toEqual([])
      }),
    { layer: NodeServices.layer },
  )
})
