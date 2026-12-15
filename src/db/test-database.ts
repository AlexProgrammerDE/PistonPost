import type { Database as SqliteClient } from "bun:sqlite"

import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { Context, Effect, Layer } from "effect"

import { createSqliteDatabase } from "./database"
import { Database } from "./database-service"
import { d1Binding } from "./test-d1-binding"

const migrationsFolder = new URL("../../drizzle", import.meta.url).pathname

export function createMigratedTestDatabase() {
  const database = createSqliteDatabase()
  migrate(database, { migrationsFolder })
  return database
}

/**
 * The `Database` service over a test's SQLite connection. Programs query the same rows that the
 * test reads and writes through its own Drizzle client, through Drizzle's D1 driver as in
 * production. Each build opens one session, as one request does.
 */
export function testDatabaseLayer(database: { readonly $client: SqliteClient }) {
  return Database.layer(d1Binding(database.$client))
}

/** A migrated test database that closes when the surrounding scope ends, even after a failure. */
export const scopedTestDatabase = <A extends { readonly database: TestDatabase }>(
  setup: (database: TestDatabase) => A,
) =>
  Effect.acquireRelease(Effect.sync(createSqliteDatabase), (database) =>
    Effect.sync(() => {
      database.$client.close()
    }),
  ).pipe(
    Effect.map((database) => {
      migrate(database, { migrationsFolder })
      return setup(database)
    }),
  )

type TestDatabase = ReturnType<typeof createMigratedTestDatabase>

/** The test's own Drizzle client over bun:sqlite, for seeding and reading rows directly. */
export class TestSqlite extends Context.Service<TestSqlite, TestDatabase>()(
  "pistonpost/db/test-database/TestSqlite",
) {}

const testSqliteLayer = Layer.effect(
  TestSqlite,
  Effect.acquireRelease(Effect.sync(createMigratedTestDatabase), (database) =>
    Effect.sync(() => {
      database.$client.close()
    }),
  ),
)

/**
 * A migrated database for one test: `TestSqlite` for fixtures and the `Database` service over the
 * same connection. Pass it as the `layer` option of `effectTest`. It closes when the test ends.
 */
export const migratedTestDatabaseLayer = TestSqlite.pipe(
  Effect.map(testDatabaseLayer),
  Layer.unwrap,
  Layer.provideMerge(testSqliteLayer),
)
