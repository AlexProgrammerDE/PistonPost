import { Database } from "bun:sqlite"
import { describe, expect } from "bun:test"

import * as NodeServices from "@effect/platform-node/NodeServices"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { Effect, FileSystem, Path, Schema } from "effect"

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

describe("comment reply delete rule migration", () => {
  effectTest(
    "keeps existing reply links while foreign keys stay enforced, as on D1",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const temporaryFolder = yield* fs.makeTempDirectoryScoped({
          prefix: "pistonpost-migrations-",
        })
        const client = yield* Effect.acquireRelease(
          Effect.sync(() => new Database(":memory:", { create: true, strict: true })),
          (sqlite) =>
            Effect.sync(() => {
              sqlite.close()
            }),
        )
        client.run("PRAGMA foreign_keys = ON")
        yield* fs.copy(migrationsFolder, temporaryFolder)
        const journalPath = path.join(temporaryFolder, "meta", "_journal.json")
        const journalText = yield* fs.readFileString(journalPath)
        const journal = yield* Schema.decodeEffect(journalJson)(journalText, {
          errors: "all",
        })
        // Seed replies on the schema that production has before the delete rule changes.
        const seedJournalText = yield* Schema.encodeEffect(journalJson)({
          ...journal,
          entries: journal.entries.filter(({ idx }) => idx <= 23),
        })
        yield* fs.writeFileString(journalPath, seedJournalText)

        const database = drizzle(client)
        migrate(database, { migrationsFolder: temporaryFolder })
        client.run(
          `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
          VALUES ('author', 'Author', 'author@example.com', 1, 1, 1),
            ('replier', 'Replier', 'replier@example.com', 1, 1, 1)`,
        )
        client.run(
          `INSERT INTO posts (id, author_id, type, status, title, text_content)
          VALUES ('post', 'replier', 'text', 'draft', 'Post', 'Body')`,
        )
        client.run(
          `INSERT INTO comments (id, post_id, author_id, parent_id, content)
          VALUES ('parent', 'post', 'author', NULL, 'First'),
            ('reply', 'post', 'replier', 'parent', 'Reply')`,
        )

        yield* fs.writeFileString(journalPath, journalText)
        migrate(database, { migrationsFolder: temporaryFolder })

        expect(client.query("SELECT id, parent_id FROM comments ORDER BY id").all()).toEqual([
          { id: "parent", parent_id: null },
          { id: "reply", parent_id: "parent" },
        ])
        expect(
          client.query("SELECT name FROM sqlite_master WHERE name = '__comment_parents'").all(),
        ).toEqual([])

        client.run("DELETE FROM user WHERE id = 'author'")
        expect(client.query("SELECT id, parent_id FROM comments").all()).toEqual([
          { id: "reply", parent_id: null },
        ])
      }),
    { layer: NodeServices.layer },
  )
})
