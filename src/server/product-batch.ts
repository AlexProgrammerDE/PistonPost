import { and, eq, gt } from "drizzle-orm"
import { DateTime, Context, Effect, Layer } from "effect"

import type { D1DatabaseClient } from "@/db/d1-database"
import { Database, type DatabaseError, query } from "@/db/database-service"
import * as schema from "@/db/schema"
import {
  productEmailBatchJob,
  productEmailJob,
  type ProductEmailBatchJob,
  type ProductEmailJob,
} from "@/email/jobs"

import { bindingOperation, type OperationError } from "./operation"
import { OutboxRepository } from "./outbox-repository"
import { withOutboxClaim } from "./queue-job"

type ProductJob = ProductEmailJob | ProductEmailBatchJob

/** Cloudflare Queues accepts at most 100 messages in one `sendBatch` call. */
const QUEUE_SEND_BATCH_LIMIT = 100

export class ProductBatchStore extends Context.Service<
  ProductBatchStore,
  {
    readonly campaign: (
      id: string,
    ) => Effect.Effect<
      { status: "draft" | "sending" | "sent" } | undefined,
      DatabaseError | OperationError
    >
    readonly recipients: (
      cursor: string | null,
    ) => Effect.Effect<{ id: string }[], DatabaseError | OperationError>
    readonly stage: (jobs: ProductEmailJob[]) => Effect.Effect<void, DatabaseError | OperationError>
    readonly continue: (
      job: ProductEmailBatchJob,
    ) => Effect.Effect<void, DatabaseError | OperationError>
    readonly finish: (campaignId: string) => Effect.Effect<void, DatabaseError | OperationError>
  }
>()("pistonpost/server/product-batch/ProductBatchStore") {}

export class ProductBatchDispatch extends Context.Service<
  ProductBatchDispatch,
  {
    readonly send: (jobs: ProductJob[]) => Effect.Effect<void, DatabaseError | OperationError>
  }
>()("pistonpost/server/product-batch/ProductBatchDispatch") {}

/** The store runs on the `Database` session that is current when the layer is built. */
export const productBatchStoreLayer = Layer.effect(
  ProductBatchStore,
  Effect.gen(function* () {
    const session = yield* Database
    const run = <A>(operation: string, statement: (database: D1DatabaseClient) => PromiseLike<A>) =>
      query(operation, statement).pipe(Effect.provideService(Database, session))
    return {
      campaign: (id) =>
        run("product-batch.campaign", (database) =>
          database
            .select({ status: schema.emailCampaigns.status })
            .from(schema.emailCampaigns)
            .where(eq(schema.emailCampaigns.id, id))
            .get(),
        ),
      recipients: (cursor) =>
        run("product-batch.recipients", (database) =>
          database
            .select({ id: schema.user.id })
            .from(schema.user)
            .innerJoin(schema.userSettings, eq(schema.userSettings.userId, schema.user.id))
            .where(
              and(
                eq(schema.userSettings.productNotifications, true),
                cursor ? gt(schema.user.id, cursor) : undefined,
              ),
            )
            .orderBy(schema.user.id)
            .limit(100),
        ),
      stage: (jobs) => {
        const [first, ...remaining] = jobs
        if (!first) return Effect.void
        // Each recipient's outbox row and delivery row commit with the rest of the batch.
        return run("product-batch.stage-recipients", (database) => {
          const statements = (job: ProductEmailJob) =>
            [
              database
                .insert(schema.outbox)
                .values({ id: job.idempotencyKey, kind: job.type, payload: job })
                .onConflictDoNothing(),
              database
                .insert(schema.emailCampaignDeliveries)
                .values({
                  id: job.idempotencyKey,
                  campaignId: job.campaignId,
                  recipientUserId: job.recipientUserId,
                })
                .onConflictDoNothing(),
            ] as const
          return database.batch([
            ...statements(first),
            ...remaining.flatMap((job) => statements(job)),
          ])
        }).pipe(Effect.asVoid)
      },
      continue: (job) =>
        run("product-batch.continuation", (database) =>
          database
            .insert(schema.outbox)
            .values({ id: job.idempotencyKey, kind: job.type, payload: job })
            .onConflictDoNothing(),
        ).pipe(Effect.asVoid),
      finish: Effect.fn("ProductBatch.finish")(function* (campaignId: string) {
        const now = yield* DateTime.nowAsDate
        yield* run("product-batch.finish-campaign", (database) =>
          database
            .update(schema.emailCampaigns)
            .set({ status: "sent", sentAt: now, updatedAt: now })
            .where(eq(schema.emailCampaigns.id, campaignId)),
        )
      }),
    }
  }),
)

export function productBatchDispatchLayer(send: (jobs: ProductJob[]) => Promise<unknown>) {
  return Layer.succeed(ProductBatchDispatch, {
    send: (jobs) =>
      bindingOperation("product-batch.dispatch", () => send(jobs)).pipe(Effect.asVoid),
  })
}

export const deliverProductBatch = Effect.fn("Queue.deliverProductBatch")(function* (
  job: ProductEmailBatchJob,
) {
  return yield* withOutboxClaim(job, (claim) =>
    Effect.gen(function* () {
      const outbox = yield* OutboxRepository
      const store = yield* ProductBatchStore
      const dispatch = yield* ProductBatchDispatch
      const campaign = yield* store.campaign(job.campaignId)
      if (!campaign || campaign.status === "draft") {
        yield* outbox.complete(job.idempotencyKey, claim.attempt, "batch-created")
        return
      }
      const recipients = yield* store.recipients(job.cursorUserId)
      const jobs = recipients.map(({ id }) => productEmailJob(id, job.campaignId))
      const last = recipients.at(-1)
      const next =
        recipients.length === 100 && last ? productEmailBatchJob(job.campaignId, last.id) : null
      const batches: ProductEmailJob[][] = []
      for (let offset = 0; offset < jobs.length; offset += 25)
        batches.push(jobs.slice(offset, offset + 25))
      // Once publication starts, finish staging, submission and this claim's settlement.
      yield* Effect.gen(function* () {
        yield* Effect.forEach(batches, (batch) => store.stage(batch), { concurrency: 4 })
        if (next) yield* store.continue(next)
        else yield* store.finish(job.campaignId)
        const dispatchJobs: ProductJob[] = next ? [...jobs, next] : jobs
        for (let offset = 0; offset < dispatchJobs.length; offset += QUEUE_SEND_BATCH_LIMIT)
          yield* dispatch.send(dispatchJobs.slice(offset, offset + QUEUE_SEND_BATCH_LIMIT))
        yield* outbox.complete(job.idempotencyKey, claim.attempt, "batch-created")
      }).pipe(Effect.uninterruptible)
    }),
  )
})
