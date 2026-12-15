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
  entries: Schema.Struct({
    idx: Schema.Finite,
    version: Schema.String,
    when: Schema.Finite,
    tag: Schema.String,
    breakpoints: Schema.Boolean,
  }).pipe(Schema.Array, Schema.mutable),
})
const journalJson = Schema.fromJsonString(journalSchema)
const migratedAccountSchema = Schema.Struct({
  issuer: Schema.String,
  account_id: Schema.String,
})
const tableColumnsSchema = Schema.Struct({
  name: Schema.String,
  notnull: Schema.Finite,
}).pipe(Schema.Array)
const tableIndexesSchema = Schema.Struct({
  name: Schema.String,
  unique: Schema.Finite,
}).pipe(Schema.Array)

const decodeAll = <S extends Schema.Top>(schema: S, input: unknown) =>
  Schema.decodeUnknownEffect(schema)(input, { errors: "all" })

/** Copies the SQL migrations into `targetFolder` and returns the original journal. */
const copyMigrations = Effect.fn("copyMigrations")(function* (targetFolder: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.join(targetFolder, "meta"))
  const filenames = yield* fs.readDirectory(migrationsFolder)
  yield* Effect.forEach(
    filenames.filter((filename) => filename.endsWith(".sql")),
    (filename) => fs.copy(path.join(migrationsFolder, filename), path.join(targetFolder, filename)),
    { concurrency: "unbounded", discard: true },
  )

  const journalText = yield* fs.readFileString(path.join(migrationsFolder, "meta", "_journal.json"))
  return yield* decodeAll(journalJson, journalText)
})

describe("Better Auth account issuer migration", () => {
  effectTest(
    "preserves credential accounts through issuer backfill and removal",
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
        const journalPath = path.join(temporaryFolder, "meta", "_journal.json")
        const writeJournal = (journal: typeof journalSchema.Type) =>
          Effect.flatMap(Schema.encodeEffect(journalJson)(journal), (text) =>
            fs.writeFileString(journalPath, text),
          )

        const journal = yield* copyMigrations(temporaryFolder)
        yield* writeJournal({
          ...journal,
          entries: journal.entries.filter((entry) => entry.idx <= 17),
        })

        const database = drizzle(client)
        migrate(database, { migrationsFolder: temporaryFolder })
        client.run(
          `INSERT INTO user
            (id, name, email, email_verified, created_at, updated_at)
          VALUES
            ('user-1', 'Migration User', 'migration@example.com', 1, 1, 1)`,
        )
        client.run(
          `INSERT INTO account
            (id, account_id, provider_id, user_id, password, created_at, updated_at)
          VALUES
            ('account-1', 'legacy-account-id', 'credential', 'user-1', 'hash', 1, 1)`,
        )

        yield* writeJournal({
          ...journal,
          entries: journal.entries.filter((entry) => entry.idx <= 20),
        })
        migrate(database, { migrationsFolder: temporaryFolder })

        const account = yield* decodeAll(
          migratedAccountSchema,
          client.query("SELECT issuer, account_id FROM account WHERE id = 'account-1'").get(),
        )
        const columns = yield* decodeAll(
          tableColumnsSchema,
          client.query("PRAGMA table_info('account')").all(),
        )
        const issuerColumn = columns.find((column) => column.name === "issuer")
        const indexes = yield* decodeAll(
          tableIndexesSchema,
          client.query("PRAGMA index_list('account')").all(),
        )
        const issuerIndex = indexes.find((index) => index.name === "account_issuer_accountId_uidx")

        expect(account).toEqual({ issuer: "local:credential", account_id: "user-1" })
        expect(issuerColumn?.notnull).toBe(1)
        expect(issuerIndex?.unique).toBe(1)

        yield* writeJournal(journal)
        migrate(database, { migrationsFolder: temporaryFolder })

        const preservedAccount = client
          .query("SELECT id, account_id, provider_id, user_id, password FROM account WHERE id = ?")
          .get("account-1")
        expect(preservedAccount).toEqual({
          id: "account-1",
          account_id: "user-1",
          provider_id: "credential",
          user_id: "user-1",
          password: "hash",
        })
        const columnsAfterRemoval = yield* decodeAll(
          tableColumnsSchema,
          client.query("PRAGMA table_info('account')").all(),
        )
        expect(columnsAfterRemoval).not.toContainEqual(expect.objectContaining({ name: "issuer" }))
        client.run(
          `INSERT INTO account
            (id, account_id, provider_id, user_id, password, created_at, updated_at)
          VALUES
            ('account-2', 'user-1', 'another-provider', 'user-1', NULL, 1, 1)`,
        )
        expect(client.query("SELECT COUNT(*) AS count FROM account").get()).toEqual({ count: 2 })
      }),
    { layer: NodeServices.layer },
  )
})
