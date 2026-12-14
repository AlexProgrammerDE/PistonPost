import { afterEach, describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Deferred, Effect, Fiber, Layer } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "@/db/test-database"
import { productEmailBatchJob, productEmailJob } from "@/email/jobs"
import { effectTest } from "@/tests/effect-test"

import { outboxRepositoryLayer } from "./outbox-repository"
import {
  deliverProductBatch,
  ProductBatchDispatch,
  ProductBatchStore,
  productBatchDispatchLayer,
  productBatchStoreLayer,
} from "./product-batch"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.$client.close()
})
function setup(count: number) {
  const db = createMigratedTestDatabase()
  databases.push(db)
  for (let index = 0; index < count; index++) {
    const id = `user-${index.toString().padStart(3, "0")}`
    db.insert(schema.user)
      .values(createUser({ id, email: `${id}@example.com` }))
      .run()
    db.insert(schema.userSettings).values({ userId: id, productNotifications: true }).run()
  }
  db.insert(schema.user)
    .values(createUser({ id: "opted-out", email: "opted-out@example.com" }))
    .run()
  db.insert(schema.userSettings).values({ userId: "opted-out", productNotifications: false }).run()
  db.insert(schema.emailCampaigns)
    .values({
      id: "campaign",
      status: "sending",
      subject: "Update",
      preview: "Preview",
      heading: "Update",
      message: "A product update",
    })
    .run()
  const services = Layer.mergeAll(outboxRepositoryLayer, productBatchStoreLayer).pipe(
    Layer.provide(testDatabaseLayer(db)),
  )
  return { db, services, job: productEmailBatchJob("campaign", null) }
}

describe("product campaign batch workflow", () => {
  effectTest(
    "persists recipients and continuation before dispatch, then completes the final page",
    () =>
      Effect.gen(function* () {
        const { db, services, job } = setup(101)
        const sent: { type: string; idempotencyKey: string }[][] = []
        const dispatch = productBatchDispatchLayer((jobs) => {
          if (jobs.length > 100) {
            return Promise.reject(new Error("Queues accepts at most 100 messages per batch."))
          }
          for (const next of jobs)
            expect(
              db
                .select()
                .from(schema.outbox)
                .where(eq(schema.outbox.id, next.idempotencyKey))
                .get(),
            ).toBeDefined()
          sent.push(jobs)
          return Promise.resolve()
        })
        const layer = Layer.merge(services, dispatch)
        yield* deliverProductBatch(job).pipe(Effect.provide(layer))
        expect(db.select().from(schema.emailCampaignDeliveries).all()).toHaveLength(100)
        expect(db.select().from(schema.emailCampaigns).get()?.status).toBe("sending")
        const next = productEmailBatchJob("campaign", "user-099")
        expect(sent.map((jobs) => jobs.length)).toEqual([100, 1])
        expect(sent[1]).toEqual([next])
        yield* deliverProductBatch(next).pipe(Effect.provide(layer))
        expect(db.select().from(schema.emailCampaignDeliveries).all()).toHaveLength(101)
        expect(db.select().from(schema.emailCampaigns).get()).toMatchObject({
          status: "sent",
          sentAt: expect.any(Date),
        })
        expect(sent[2]?.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
          productEmailJob("user-100", "campaign").idempotencyKey,
        ])
      }),
  )

  effectTest("a failed dispatch retains durable jobs and retry does not duplicate recipients", () =>
    Effect.gen(function* () {
      const { db, services, job } = setup(2)
      const dispatchFailure = yield* deliverProductBatch(job).pipe(
        Effect.provide(
          Layer.merge(
            services,
            productBatchDispatchLayer(() => Promise.reject(new Error("queue unavailable"))),
          ),
        ),
        Effect.flip,
      )
      expect(dispatchFailure).toMatchObject({ operation: "product-batch.dispatch" })
      expect(db.select().from(schema.emailCampaignDeliveries).all()).toHaveLength(2)
      const failed = db
        .select()
        .from(schema.outbox)
        .where(eq(schema.outbox.id, job.idempotencyKey))
        .get()
      expect(failed).toMatchObject({ leaseExpiresAt: null, processedAt: null })
      db.update(schema.outbox)
        .set({ availableAt: new Date(0) })
        .where(eq(schema.outbox.id, job.idempotencyKey))
        .run()
      yield* deliverProductBatch(job).pipe(
        Effect.provide(
          Layer.merge(
            services,
            productBatchDispatchLayer(() => Promise.resolve()),
          ),
        ),
      )
      expect(db.select().from(schema.emailCampaignDeliveries).all()).toHaveLength(2)
      expect(
        db.select().from(schema.outbox).where(eq(schema.outbox.id, job.idempotencyKey)).get()
          ?.completedReason,
      ).toBe("batch-created")
    }),
  )

  effectTest(
    "interruption during dispatch waits for settlement and a replay does not submit again",
    () =>
      Effect.gen(function* () {
        const { db, services, job } = setup(1)
        const started = Deferred.makeUnsafe<undefined>()
        const finish = Deferred.makeUnsafe<undefined>()
        let submissions = 0
        const layer = Layer.merge(
          services,
          Layer.succeed(ProductBatchDispatch, {
            send: () =>
              Effect.gen(function* () {
                submissions++
                yield* Deferred.succeed(started, undefined)
                yield* Deferred.await(finish)
              }),
          }),
        )
        const delivery = yield* deliverProductBatch(job).pipe(
          Effect.provide(layer),
          Effect.forkChild,
        )
        yield* Deferred.await(started)
        yield* Fiber.interrupt(delivery).pipe(Effect.forkChild)
        yield* Effect.yieldNow
        expect(
          db.select().from(schema.outbox).where(eq(schema.outbox.id, job.idempotencyKey)).get()
            ?.processedAt,
        ).toBeNull()
        yield* Deferred.succeed(finish, undefined)
        yield* Fiber.await(delivery)
        expect(
          db.select().from(schema.outbox).where(eq(schema.outbox.id, job.idempotencyKey)).get()
            ?.processedAt,
        ).toBeInstanceOf(Date)
        yield* deliverProductBatch(job).pipe(Effect.provide(layer))
        expect(submissions).toBe(1)
      }),
  )

  effectTest("staging rolls back its outbox row if the recipient receipt cannot be saved", () =>
    Effect.gen(function* () {
      const { db, services } = setup(0)
      const stage = Effect.gen(function* () {
        const store = yield* ProductBatchStore
        yield* store.stage([productEmailJob("missing-user", "campaign")])
      })
      const stageFailure = yield* stage.pipe(Effect.provide(services), Effect.flip)
      expect(stageFailure).toMatchObject({ operation: "product-batch.stage-recipients" })
      expect(db.select().from(schema.outbox).all()).toHaveLength(0)
      expect(db.select().from(schema.emailCampaignDeliveries).all()).toHaveLength(0)
    }),
  )
})
