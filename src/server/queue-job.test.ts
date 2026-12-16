import { describe, expect } from "bun:test"

import { eq, sql } from "drizzle-orm"
import { Cause, Deferred, Effect, Exit, Fiber, Layer } from "effect"

import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"
import { currentDate, utcDate } from "@/tests/test-time"

import { OutboxRepository, outboxRepositoryLayer } from "./outbox-repository"
import { QueueDeliveryError, withOutboxClaim } from "./queue-job"

/** The outbox repository over a migrated test database, with `TestSqlite` to read its rows. */
const outboxDatabase = {
  layer: outboxRepositoryLayer.pipe(Layer.provideMerge(migratedTestDatabaseLayer)),
}

const job = { idempotencyKey: "job-one", type: "test" }

describe("outbox job lifetime", () => {
  effectTest(
    "releases a claim when an interruptible lookup is cancelled before submission",
    () =>
      Effect.gen(function* () {
        const db = yield* TestSqlite
        const started = yield* Deferred.make<undefined>()
        const result = yield* withOutboxClaim(job, () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined)
            return yield* Effect.never
          }),
        ).pipe(Effect.forkChild)
        yield* Deferred.await(started)
        yield* Fiber.interrupt(result)
        const exit = yield* Fiber.await(result)
        expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true)
        expect(db.select().from(schema.outbox).get()).toMatchObject({
          attempts: 1,
          leaseExpiresAt: null,
          processedAt: null,
        })
      }),
    outboxDatabase,
  )

  effectTest(
    "waits for a submitted delivery and its checkpoint before interruption returns",
    () =>
      Effect.gen(function* () {
        const db = yield* TestSqlite
        const submitted = yield* Deferred.make<undefined>()
        const finish = yield* Deferred.make<undefined>()
        let settled = false
        const result = yield* withOutboxClaim(job, (claim) =>
          Effect.gen(function* () {
            const outbox = yield* OutboxRepository
            yield* Deferred.succeed(submitted, undefined)
            yield* Deferred.await(finish)
            yield* outbox.complete(job.idempotencyKey, claim.attempt, "provider-accepted")
          }).pipe(Effect.uninterruptible),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              settled = true
            }),
          ),
          Effect.forkChild,
        )
        yield* Deferred.await(submitted)
        // The caller cancels without waiting, like an aborted request signal.
        yield* Fiber.interrupt(result).pipe(Effect.forkChild)
        yield* Effect.yieldNow
        expect(settled).toBe(false)
        expect(db.select().from(schema.outbox).get()?.leaseExpiresAt).not.toBeNull()
        yield* Deferred.succeed(finish, undefined)
        yield* Fiber.await(result)
        expect(db.select().from(schema.outbox).get()).toMatchObject({
          processedAt: expect.any(Date),
          completedReason: "provider-accepted",
          leaseExpiresAt: null,
          lastError: null,
        })
      }),
    outboxDatabase,
  )

  effectTest(
    "releases defective work and keeps provider rate-limit spacing",
    () =>
      Effect.gen(function* () {
        const db = yield* TestSqlite
        yield* withOutboxClaim(job, () =>
          Effect.sync(() => decodeURIComponent("%")).pipe(Effect.asVoid),
        ).pipe(Effect.exit)
        expect(db.select().from(schema.outbox).get()?.leaseExpiresAt).toBeNull()
        db.update(schema.outbox)
          .set({ availableAt: utcDate(0) })
          .where(sql`true`)
          .run()
        const now = (yield* currentDate).getTime()
        yield* withOutboxClaim(job, () =>
          Effect.fail(
            QueueDeliveryError.make({ operation: "provider-limit", retryAfterSeconds: 120 }),
          ),
        ).pipe(Effect.exit)
        const row = db.select().from(schema.outbox).get()
        expect(row?.availableAt.getTime()).toBeGreaterThanOrEqual(now + 120_000)
        expect(row?.lastError).toBe("QueueDeliveryError")
      }),
    outboxDatabase,
  )

  effectTest(
    "asks the queue to wait as long as the released outbox row",
    () =>
      Effect.gen(function* () {
        const db = yield* TestSqlite
        const now = (yield* currentDate).getTime()
        const failure = yield* withOutboxClaim(job, () =>
          Effect.fail(
            QueueDeliveryError.make({ operation: "provider-busy", retryAfterSeconds: 5 }),
          ),
        ).pipe(Effect.flip)
        expect(failure).toMatchObject({
          operation: "provider-busy",
          retryAfterSeconds: 30,
        })
        const row = db.select().from(schema.outbox).get()
        expect(row?.availableAt.getTime()).toBeGreaterThanOrEqual(now + 30_000)
        expect(row?.availableAt.getTime()).toBeLessThan(now + 32_000)
      }),
    outboxDatabase,
  )

  effectTest(
    "does not execute completed or deferred work",
    () =>
      Effect.gen(function* () {
        const db = yield* TestSqlite
        const repository = yield* OutboxRepository
        yield* repository.ensure(job.idempotencyKey, job.type, job)
        const now = yield* currentDate
        db.update(schema.outbox)
          .set({ availableAt: utcDate(now.getTime() + 120_000) })
          .where(sql`true`)
          .run()
        let called = false
        const run = withOutboxClaim(job, () =>
          Effect.sync(() => {
            called = true
          }),
        )
        const deferred = yield* Effect.flip(run)
        expect(deferred).toMatchObject({ operation: "outbox-deferred" })
        db.update(schema.outbox)
          .set({ availableAt: utcDate(0), processedAt: now })
          .where(eq(schema.outbox.id, job.idempotencyKey))
          .run()
        yield* run
        expect(called).toBe(false)
      }),
    outboxDatabase,
  )
})
