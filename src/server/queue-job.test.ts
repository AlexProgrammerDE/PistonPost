import { afterEach, describe, expect } from "bun:test"

import { eq, sql } from "drizzle-orm"
import { Cause, Deferred, Effect, Exit, Fiber, Layer } from "effect"

import * as schema from "@/db/schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"

import { makeOutboxRepository, OutboxRepository, outboxRepositoryLayer } from "./outbox-repository"
import { QueueDeliveryError, withOutboxClaim } from "./queue-job"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.$client.close()
})
function setup() {
  const db = createMigratedTestDatabase()
  databases.push(db)
  return {
    db,
    layer: outboxRepositoryLayer.pipe(Layer.provide(testDatabaseLayer(db))),
    job: { idempotencyKey: "job-one", type: "test" },
  }
}

describe("outbox job lifetime", () => {
  effectTest("releases a claim when an interruptible lookup is cancelled before submission", () =>
    Effect.gen(function* () {
      const { db, layer, job } = setup()
      const started = yield* Deferred.make<undefined>()
      const result = yield* withOutboxClaim(job, () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined)
          return yield* Effect.never
        }),
      ).pipe(Effect.provide(layer), Effect.forkChild)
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
  )

  effectTest("waits for a submitted delivery and its checkpoint before interruption returns", () =>
    Effect.gen(function* () {
      const { db, layer, job } = setup()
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
        Effect.provide(layer),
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
  )

  effectTest("releases defective work and keeps provider rate-limit spacing", () =>
    Effect.gen(function* () {
      const { db, layer, job } = setup()
      yield* withOutboxClaim(job, () => Effect.die(new Error("defect"))).pipe(
        Effect.provide(layer),
        Effect.exit,
      )
      expect(db.select().from(schema.outbox).get()?.leaseExpiresAt).toBeNull()
      db.update(schema.outbox)
        .set({ availableAt: new Date(0) })
        .where(sql`true`)
        .run()
      const now = Date.now()
      yield* withOutboxClaim(job, () =>
        Effect.fail(
          QueueDeliveryError.make({ operation: "provider-limit", retryAfterSeconds: 120 }),
        ),
      ).pipe(Effect.provide(layer), Effect.exit)
      const row = db.select().from(schema.outbox).get()
      expect(row?.availableAt.getTime()).toBeGreaterThanOrEqual(now + 120_000)
      expect(row?.lastError).toBe("QueueDeliveryError")
    }),
  )

  effectTest("asks the queue to wait as long as the released outbox row", () =>
    Effect.gen(function* () {
      const { db, layer, job } = setup()
      const now = Date.now()
      const failure = yield* withOutboxClaim(job, () =>
        Effect.fail(QueueDeliveryError.make({ operation: "provider-busy", retryAfterSeconds: 5 })),
      ).pipe(Effect.flip, Effect.provide(layer))
      expect(failure).toMatchObject({
        operation: "provider-busy",
        retryAfterSeconds: 30,
      })
      const row = db.select().from(schema.outbox).get()
      expect(row?.availableAt.getTime()).toBeGreaterThanOrEqual(now + 30_000)
      expect(row?.availableAt.getTime()).toBeLessThan(now + 32_000)
    }),
  )

  effectTest("does not execute completed or deferred work", () =>
    Effect.gen(function* () {
      const { db, layer, job } = setup()
      const repository = yield* makeOutboxRepository.pipe(Effect.provide(testDatabaseLayer(db)))
      yield* repository.ensure(job.idempotencyKey, job.type, job)
      db.update(schema.outbox)
        .set({ availableAt: new Date(Date.now() + 120_000) })
        .where(sql`true`)
        .run()
      let called = false
      const run = withOutboxClaim(job, () =>
        Effect.sync(() => {
          called = true
        }),
      ).pipe(Effect.provide(layer))
      const deferred = yield* Effect.flip(run)
      expect(deferred).toMatchObject({ operation: "outbox-deferred" })
      db.update(schema.outbox)
        .set({ availableAt: new Date(0), processedAt: new Date() })
        .where(eq(schema.outbox.id, job.idempotencyKey))
        .run()
      yield* run
      expect(called).toBe(false)
    }),
  )
})
