import { Context, Effect, Layer } from "effect"

import { DatabaseError } from "@/server/operation"

import { createD1Database, type D1DatabaseClient } from "./d1-database"

export { DatabaseError } from "@/server/operation"

/**
 * Runs one database driver call. An executing D1 call cannot be cancelled, so the call settles
 * before its owner can finish. Read models that also run on SQLite in tests use this directly.
 */
export function databaseOperation<A>(operation: string, task: () => A | PromiseLike<A>) {
  return Effect.tryPromise({
    try: () => Promise.resolve(task()),
    catch: (cause) => DatabaseError.make({ operation, cause }),
  }).pipe(Effect.uninterruptible)
}

/** The request's D1 session, wrapped by Drizzle. One layer build creates one session. */
export class Database extends Context.Service<Database, { readonly client: D1DatabaseClient }>()(
  "pistonpost/db/database-service/Database",
) {
  static layer(binding: D1Database, constraint: D1SessionConstraint = "first-primary") {
    return Layer.sync(Database, () => ({ client: createD1Database(binding, constraint) }))
  }

  static fromClient(client: D1DatabaseClient) {
    return Layer.succeed(Database, { client })
  }
}

/** Runs a program with a new session on the binding, opened when the program starts. */
export function withDatabase(
  binding: D1Database,
  constraint: D1SessionConstraint = "first-primary",
) {
  return Effect.provideServiceEffect(
    Database,
    Effect.sync(() => ({ client: createD1Database(binding, constraint) })),
  )
}

/** The Drizzle client of the current session, for read models that take it as an argument. */
export const databaseClient = Database.pipe(Effect.map(({ client }) => client))

/** Runs one query on the current session and names it for failures. */
export function query<A>(operation: string, run: (database: D1DatabaseClient) => PromiseLike<A>) {
  return Effect.flatMap(databaseClient, (client) => databaseOperation(operation, () => run(client)))
}

type BatchStatements = Parameters<D1DatabaseClient["batch"]>[0]

/** Runs Drizzle statements as one D1 batch, which commits or fails as a unit. */
export function batch<const Statements extends BatchStatements>(
  operation: string,
  statements: (database: D1DatabaseClient) => Statements,
) {
  return query(operation, (database) => database.batch(statements(database)))
}
