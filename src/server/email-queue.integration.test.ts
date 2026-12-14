import type { Database } from "bun:sqlite"
import { afterEach, describe, expect, mock, test } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect, Exit, Layer } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { createMigratedTestDatabase } from "@/db/test-database"
import { productEmailJob } from "@/email/jobs"
import { commentPushJob } from "@/push/jobs"
import { PushTransport } from "@/push/transport"
import { effectTest } from "@/tests/effect-test"

import { FEED_CACHE_TAG } from "./cache-tags"
import { outboxRepositoryLayer } from "./outbox-repository"
import { PushJobResolver } from "./push-job-resolver"

const purgedTags: string[][] = []
let purgeSucceeds = true
void mock.module("cloudflare:workers", () => ({
  cache: {
    purge: ({ tags }: { tags: string[] }) => {
      purgedTags.push(tags)
      return Promise.resolve({ success: purgeSucceeds })
    },
  },
}))
const { deliverPushJob, handleQueue } = await import("./email-queue")

type Row = Record<string, unknown>

/** A D1 session over bun:sqlite with the statement surface Drizzle's D1 driver calls. */
function d1Binding(client: Database) {
  const prepare = (query: string, params: readonly unknown[] = []) => {
    const statement = client.query<Row, never[]>(query)
    const bound = params as never[]
    const rows = () => statement.all(...bound)
    return {
      rows,
      bind: (...next: unknown[]) => prepare(query, next),
      all: () => Promise.resolve({ results: rows(), success: true, meta: {} }),
      raw: () => Promise.resolve(statement.values(...bound)),
      first: () => Promise.resolve(statement.get(...bound)),
      run: () =>
        Promise.resolve({
          results: [],
          success: true,
          meta: { changes: statement.run(...bound).changes },
        }),
    }
  }
  type Statement = ReturnType<typeof prepare>
  const session = {
    prepare: (query: string) => prepare(query),
    batch: (statements: readonly Statement[]) =>
      Promise.resolve(
        client.transaction(() =>
          statements.map((statement) => ({ results: statement.rows(), success: true, meta: {} })),
        )(),
      ),
  }
  return { withSession: () => session } as unknown as D1Database
}

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []
afterEach(() => {
  for (const database of databases.splice(0)) database.$client.close()
  purgedTags.length = 0
  purgeSucceeds = true
})

function setup() {
  const database = createMigratedTestDatabase()
  databases.push(database)
  const env = {
    DB: d1Binding(database.$client),
    ANALYTICS: { writeDataPoint: () => undefined },
    EMAIL: { send: () => Promise.reject(new Error("Email is not used in these tests.")) },
  } as unknown as Cloudflare.Env
  return { database, env }
}

function queueMessage(body: unknown) {
  const acks: string[] = []
  const retryDelays: (number | undefined)[] = []
  return {
    acks,
    retryDelays,
    message: {
      id: "message-1",
      timestamp: new Date(),
      body,
      attempts: 5,
      ack: () => acks.push("ack"),
      retry: (options?: QueueRetryOptions) => {
        acks.push("retry")
        retryDelays.push(options?.delaySeconds)
      },
    } as unknown as Message,
  }
}

function outboxRow(database: ReturnType<typeof setup>["database"], id: string) {
  return database.select().from(schema.outbox).where(eq(schema.outbox.id, id)).get()
}

function seedCampaignDelivery(database: ReturnType<typeof setup>["database"]) {
  const job = productEmailJob("recipient", "campaign")
  database
    .insert(schema.user)
    .values(createUser({ id: "recipient", email: "recipient@example.com" }))
    .run()
  database
    .insert(schema.emailCampaigns)
    .values({
      id: "campaign",
      status: "sending",
      subject: "Update",
      preview: "Preview",
      heading: "Update",
      message: "A product update",
    })
    .run()
  database
    .insert(schema.outbox)
    .values({ id: job.idempotencyKey, kind: job.type, payload: job })
    .run()
  database
    .insert(schema.emailCampaignDeliveries)
    .values({ id: job.idempotencyKey, campaignId: "campaign", recipientUserId: "recipient" })
    .run()
  return job
}

function deliveryStatus(database: ReturnType<typeof setup>["database"], id: string) {
  return database
    .select({ status: schema.emailCampaignDeliveries.status })
    .from(schema.emailCampaignDeliveries)
    .where(eq(schema.emailCampaignDeliveries.id, id))
    .get()?.status
}

describe("job consumer", () => {
  const cacheJob = {
    type: "cache.invalidate",
    idempotencyKey: "cache.invalidate:test",
    tags: [FEED_CACHE_TAG, FEED_CACHE_TAG],
  }

  test("purges each cache tag once and acknowledges the job", async () => {
    const { database, env } = setup()
    const { acks, message } = queueMessage(cacheJob)

    await handleQueue({ queue: "jobs", messages: [message] } as unknown as MessageBatch, env)

    expect(acks).toEqual(["ack"])
    expect(purgedTags).toEqual([[FEED_CACHE_TAG]])
    expect(outboxRow(database, cacheJob.idempotencyKey)?.completedReason).toBe("delivered")
  })

  test("retries a failed cache purge after the outbox delay and records the operation", async () => {
    const { database, env } = setup()
    purgeSucceeds = false
    const { acks, message, retryDelays } = queueMessage(cacheJob)

    await handleQueue({ queue: "jobs", messages: [message] } as unknown as MessageBatch, env)

    expect(acks).toEqual(["retry"])
    expect(retryDelays).toEqual([30])
    const outbox = outboxRow(database, cacheJob.idempotencyKey)
    expect(outbox?.processedAt).toBeNull()
    expect(outbox?.lastError).toBe("cache-invalidation.purge")
  })

  test("retries an unreadable job after 30 seconds", async () => {
    const { env } = setup()
    const { acks, message, retryDelays } = queueMessage({ version: 1, type: "unknown" })

    await handleQueue({ queue: "jobs", messages: [message] } as unknown as MessageBatch, env)

    expect(acks).toEqual(["retry"])
    expect(retryDelays).toEqual([30])
  })
})

describe("dead-letter consumer", () => {
  test("keeps a campaign delivery that was already sent", async () => {
    const { database, env } = setup()
    const job = seedCampaignDelivery(database)
    const completedAt = new Date("2026-11-01T00:00:00.000Z")
    database
      .update(schema.outbox)
      .set({ processedAt: completedAt, completedReason: "provider-accepted" })
      .where(eq(schema.outbox.id, job.idempotencyKey))
      .run()
    database
      .update(schema.emailCampaignDeliveries)
      .set({ status: "sent", completedAt })
      .where(eq(schema.emailCampaignDeliveries.id, job.idempotencyKey))
      .run()
    const { acks, message } = queueMessage(job)

    await handleQueue(
      { queue: "jobs-dead-letter", messages: [message] } as unknown as MessageBatch,
      env,
    )

    expect(acks).toEqual(["ack"])
    expect(deliveryStatus(database, job.idempotencyKey)).toBe("sent")
    const outbox = database
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.id, job.idempotencyKey))
      .get()
    expect(outbox?.completedReason).toBe("provider-accepted")
    expect(outbox?.deadLetteredAt).toBeNull()
  })

  test("marks a queued campaign delivery as dead-lettered", async () => {
    const { database, env } = setup()
    const job = seedCampaignDelivery(database)
    const { acks, message } = queueMessage(job)

    await handleQueue(
      { queue: "jobs-dead-letter", messages: [message] } as unknown as MessageBatch,
      env,
    )

    expect(acks).toEqual(["ack"])
    expect(deliveryStatus(database, job.idempotencyKey)).toBe("dead-lettered")
    const outbox = database
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.id, job.idempotencyKey))
      .get()
    expect(outbox?.completedReason).toBe("dead-lettered")
    expect(outbox?.deadLetteredAt).toBeInstanceOf(Date)
  })
})

describe("push delivery", () => {
  effectTest(
    "does not send a push again when marking the subscription fails after the provider accepted it",
    () =>
      Effect.gen(function* () {
        const { database, env } = setup()
        const job = commentPushJob(
          { recipientUserId: "author", subscriptionId: "author-push" },
          "c1",
        )
        database
          .insert(schema.user)
          .values(createUser({ id: "author", email: "author@example.com" }))
          .run()
        database
          .insert(schema.session)
          .values({
            id: "author-session",
            userId: "author",
            token: "author-token",
            createdAt: new Date(),
            updatedAt: new Date(),
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          })
          .run()
        database
          .insert(schema.pushSubscriptions)
          .values({
            id: "author-push",
            userId: "author",
            sessionId: "author-session",
            endpoint: "https://fcm.googleapis.com/fcm/send/author",
            endpointHash: "a".repeat(64),
            p256dh: "p".repeat(64),
            auth: "a".repeat(24),
          })
          .run()
        // A real D1 failure on the bookkeeping write that follows provider acceptance.
        database.$client.run(
          "create trigger fail_push_success before update on push_subscriptions begin select raise(abort, 'write failed'); end",
        )
        let sends = 0
        const services = Layer.mergeAll(
          outboxRepositoryLayer(database),
          Layer.succeed(PushJobResolver, {
            resolve: () =>
              Effect.succeed({
                _tag: "Ready",
                target: {
                  endpoint: "https://fcm.googleapis.com/fcm/send/author",
                  expirationTime: null,
                  keys: { p256dh: "p", auth: "a" },
                },
                payload: { title: "Comment", body: "Hi", url: "/", tag: "comment" },
              } as const),
          }),
          Layer.succeed(PushTransport, {
            send: () =>
              Effect.sync(() => {
                sends += 1
              }),
          }),
        )
        const deliver = () => Effect.exit(deliverPushJob(job, env).pipe(Effect.provide(services)))

        const first = yield* deliver()
        // A queue retry of the same message must not reach the provider again.
        database
          .update(schema.outbox)
          .set({ availableAt: new Date(0) })
          .where(eq(schema.outbox.id, job.idempotencyKey))
          .run()
        const second = yield* deliver()

        expect(Exit.isSuccess(first)).toBe(true)
        expect(Exit.isSuccess(second)).toBe(true)
        expect(sends).toBe(1)
        const outbox = database
          .select()
          .from(schema.outbox)
          .where(eq(schema.outbox.id, job.idempotencyKey))
          .get()
        expect(outbox?.completedReason).toBe("provider-accepted")
      }),
  )
})
