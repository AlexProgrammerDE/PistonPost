import { describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Deferred, Effect, Exit, Fiber, Layer } from "effect"

import { effectTest } from "@/tests/effect-test"
import { failedRequest, runTestPromise } from "@/tests/run-test-effect"

import { batch, DatabaseError, query } from "./database-service"
import { createUser } from "./factories"
import * as schema from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const database = yield* TestSqlite
    database
      .insert(schema.user)
      .values(createUser({ id: "user" }))
      .run()
  }),
).pipe(Layer.provideMerge(migratedTestDatabaseLayer))

describe("Database", () => {
  effectTest(
    "runs queries on the provided D1 session",
    () =>
      Effect.gen(function* () {
        const row = yield* query("user.find", (database) =>
          database
            .select({ id: schema.user.id })
            .from(schema.user)
            .where(eq(schema.user.id, "user"))
            .get(),
        )
        expect(row).toStrictEqual({ id: "user" })
      }),
    { layer },
  )

  effectTest(
    "runs a batch as one unit",
    () =>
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
      }),
    { layer },
  )

  effectTest(
    "maps a driver failure to a DatabaseError named by the operation",
    () =>
      Effect.gen(function* () {
        const cause = new Error("no such table")
        const exit = yield* query("posts.missing", () => failedRequest(cause)).pipe(Effect.exit)
        expect(exit).toStrictEqual(
          Exit.fail(DatabaseError.make({ operation: "posts.missing", cause })),
        )
      }),
    { layer },
  )

  effectTest(
    "lets an executing operation settle before an interruption finishes",
    () =>
      Effect.gen(function* () {
        const settled = yield* Deferred.make<undefined>()
        let finished = false
        const fiber = yield* query("slow", () =>
          runTestPromise(
            settled.pipe(
              Deferred.await,
              Effect.map(() => {
                finished = true
                return finished
              }),
            ),
          ),
        ).pipe(Effect.forkChild)
        yield* Effect.yieldNow
        let interrupted = false
        const interruption = yield* Fiber.interrupt(fiber).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              interrupted = true
            }),
          ),
          Effect.forkChild,
        )
        yield* Effect.yieldNow
        expect(interrupted).toBe(false)
        yield* Deferred.succeed(settled, undefined)
        yield* Fiber.join(interruption)
        expect(finished).toBe(true)
      }),
    { layer },
  )
})
