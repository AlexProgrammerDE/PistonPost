import { afterEach, describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect, Exit, Fiber } from "effect"

import { effectTest } from "@/tests/effect-test"

import { batch, Database, DatabaseError, databaseOperation, query } from "./database-service"
import { createUser } from "./factories"
import * as schema from "./schema"
import { d1Binding } from "./test-d1-binding"
import { createMigratedTestDatabase } from "./test-database"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []
afterEach(() => {
  for (const database of databases.splice(0)) database.$client.close()
})

function databaseLayer() {
  const database = createMigratedTestDatabase()
  databases.push(database)
  database
    .insert(schema.user)
    .values(createUser({ id: "user" }))
    .run()
  return Database.layer(d1Binding(database.$client))
}

describe("Database", () => {
  effectTest("runs queries on the provided D1 session", () =>
    Effect.gen(function* () {
      const row = yield* query("user.find", (database) =>
        database
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(eq(schema.user.id, "user"))
          .get(),
      )
      expect(row).toStrictEqual({ id: "user" })
    }).pipe(Effect.provide(databaseLayer())),
  )

  effectTest("runs a batch as one unit", () =>
    Effect.gen(function* () {
      yield* batch("user.rename", (database) => [
        database.update(schema.user).set({ name: "One" }).where(eq(schema.user.id, "user")),
        database.update(schema.user).set({ name: "Two" }).where(eq(schema.user.id, "user")),
      ])
      const row = yield* query("user.name", (database) =>
        database
          .select({ name: schema.user.name })
          .from(schema.user)
          .where(eq(schema.user.id, "user"))
          .get(),
      )
      expect(row?.name).toBe("Two")
    }).pipe(Effect.provide(databaseLayer())),
  )

  effectTest("maps a driver failure to a DatabaseError named by the operation", () =>
    Effect.gen(function* () {
      const cause = new Error("no such table")
      const exit = yield* query("posts.missing", () => Promise.reject(cause)).pipe(Effect.exit)
      expect(exit).toStrictEqual(
        Exit.fail(DatabaseError.make({ operation: "posts.missing", cause })),
      )
    }).pipe(Effect.provide(databaseLayer())),
  )

  effectTest("lets an executing operation settle before an interruption finishes", () =>
    Effect.gen(function* () {
      const settled = Promise.withResolvers<undefined>()
      let finished = false
      const fiber = yield* databaseOperation("slow", () =>
        settled.promise.then(() => {
          finished = true
          return finished
        }),
      ).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      const interruption = yield* Fiber.interrupt(fiber).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      expect(interruption.pollUnsafe()).toBeUndefined()
      settled.resolve(undefined)
      yield* Fiber.join(interruption)
      expect(finished).toBe(true)
    }),
  )
})
