import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { Effect } from "effect"

import { createSqliteDatabase } from "./database"

const migrationsFolder = new URL("../../drizzle", import.meta.url).pathname

export function createMigratedTestDatabase() {
  const database = createSqliteDatabase()
  migrate(database, { migrationsFolder })
  return database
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
