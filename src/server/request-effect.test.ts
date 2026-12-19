import { Database as SqliteClient } from "bun:sqlite"
import { afterEach, describe, expect } from "bun:test"
import assert from "node:assert/strict"

import { sql } from "drizzle-orm"
import { Context, Deferred, Effect, Exit, Layer, Schema, Scope } from "effect"
import { HttpClient } from "effect/http"

import { createD1Database } from "@/db/d1-database"
import { databaseClient, DatabaseError, query } from "@/db/database-service"
import { d1Binding } from "@/db/test-d1-binding"
import { NotFoundError } from "@/domain/errors"
import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"

import { readTestBody } from "../tests/read-test-body"
import { routeHandler, runWithRequestServices } from "./request-effect"
import { ServerFunctionFailure, waitUntilEffect } from "./server-function-failure"

type RequestContext = ReturnType<typeof requestContext>

const clients: SqliteClient[] = []
afterEach(() => {
  for (const client of clients.splice(0)) client.close()
})

function requestContext() {
  const client = new SqliteClient(":memory:")
  clients.push(client)
  return { env: { DB: d1Binding(client) } }
}

const isServerFunctionFailure = Schema.is(ServerFunctionFailure)

function expectServerFunctionFailure(value: unknown) {
  expect(value).toBeInstanceOf(ServerFunctionFailure)
  assert.ok(isServerFunctionFailure(value), "Expected a ServerFunctionFailure.")
  return value
}

class Greeting extends Context.Service<Greeting, string>()(
  "pistonpost/server/request-effect.test/Greeting",
) {}

describe("server route handlers", () => {
  effectTest("answer with the program's response", () =>
    Effect.gen(function* () {
      const handler = routeHandler(({ request }: { request: Request; context: RequestContext }) =>
        Effect.succeed(new Response(request.method)),
      )
      const response = yield* Effect.promise(() =>
        handler({ request: new Request("https://example.test"), context: requestContext() }),
      )
      const body = yield* readTestBody(() => response.text())
      expect(body).toBe("GET")
    }),
  )

  effectTest("stop the program when the request is cancelled", () =>
    Effect.gen(function* () {
      const request = yield* Scope.make()
      const signal = yield* Effect.abortSignal.pipe(Scope.provide(request))
      let finished = false
      const handler = routeHandler((_arguments: { request: Request; context: RequestContext }) =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              finished = true
            }),
          ),
          Effect.as(new Response("unreachable")),
        ),
      )
      const pending = handler({
        request: new Request("https://example.test", { signal }),
        context: requestContext(),
      })
      yield* Scope.close(request, Exit.void)
      yield* rejection(pending)
      expect(finished).toBeTrue()
    }),
  )

  effectTest(
    "background work keeps the calling program's services",
    () =>
      Effect.gen(function* () {
        const background: Promise<unknown>[] = []
        const executionContext = {
          waitUntil: (promise: Promise<unknown>) => {
            background.push(promise)
          },
        }
        const done = yield* Deferred.make<string>()
        yield* waitUntilEffect(
          executionContext,
          Effect.gen(function* () {
            const greeting = yield* Greeting
            yield* Deferred.succeed(done, greeting)
          }),
        )
        const greeted = yield* Deferred.await(done)
        expect(greeted).toBe("hello")
        expect(background).toHaveLength(1)
      }),
    { layer: Layer.succeed(Greeting)("hello") },
  )
})

describe("request database", () => {
  effectTest("opens a session on the request's database binding", () =>
    Effect.gen(function* () {
      const signal = yield* Effect.abortSignal
      const result = yield* Effect.promise(() =>
        runWithRequestServices(
          query("request.answer", (database) =>
            database.get<{ answer: number }>(sql`select 42 as answer`),
          ),
          requestContext(),
          signal,
        ),
      )
      expect(result).toStrictEqual({ answer: 42 })
    }),
  )

  effectTest("reuses the session that a middleware opened", () =>
    Effect.gen(function* () {
      const signal = yield* Effect.abortSignal
      const context = requestContext()
      const database = createD1Database(context.env.DB)
      const client = yield* Effect.promise(() =>
        runWithRequestServices(databaseClient, { ...context, database }, signal),
      )
      expect(client).toBe(database)
    }),
  )

  effectTest("maps a typed failure to its public error", () =>
    Effect.gen(function* () {
      const signal = yield* Effect.abortSignal
      const failure = yield* rejection(
        runWithRequestServices(
          Effect.fail(NotFoundError.make({ entity: "post", id: "post-1" })),
          requestContext(),
          signal,
        ),
      )
      expect(expectServerFunctionFailure(failure).error).toStrictEqual({
        code: "NOT_FOUND",
        message: "The post was not found.",
      })
    }),
  )

  effectTest("hides a database failure behind an internal error", () =>
    Effect.gen(function* () {
      const signal = yield* Effect.abortSignal
      const failure = yield* rejection(
        runWithRequestServices(
          query("request.broken", (db) => db.all(sql`SELECT * FROM missing_table`)),
          requestContext(),
          signal,
        ),
      )
      const publicFailure = expectServerFunctionFailure(failure)
      expect(publicFailure.error.code).toBe("INTERNAL_ERROR")
      expect(publicFailure.cause).toBeInstanceOf(DatabaseError)
    }),
  )
})

effectTest("concurrent HTTP programs keep separate database sessions", () =>
  Effect.gen(function* () {
    const signal = yield* Effect.abortSignal
    const run = () => {
      const context = requestContext()
      const database = createD1Database(context.env.DB)
      const program = Effect.gen(function* () {
        return { http: yield* HttpClient.HttpClient, session: yield* databaseClient, database }
      })
      return Effect.promise(() => runWithRequestServices(program, { ...context, database }, signal))
    }
    const [first, second] = yield* Effect.all([run(), run()], { concurrency: "unbounded" })
    expect(first.http).toBe(second.http)
    expect(first.session).toBe(first.database)
    expect(second.session).toBe(second.database)
    expect(first.session).not.toBe(second.session)
  }),
)
