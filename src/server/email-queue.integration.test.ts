import { afterEach, describe, expect, mock } from "bun:test"
import assert from "node:assert/strict"

import { eq } from "drizzle-orm"
import { Effect, Exit, Layer } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { d1Binding } from "@/db/test-d1-binding"
import {
  createMigratedTestDatabase,
  migratedTestDatabaseLayer,
  TestSqlite,
} from "@/db/test-database"
import { productEmailJob } from "@/email/jobs"
import { commentPushJob } from "@/push/jobs"
import { PushTransport } from "@/push/transport"
import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"
import { currentDate, utcDate } from "@/tests/test-time"

import { FEED_CACHE_TAG } from "./cache-tags"
import type { QueueEnv } from "./email-queue"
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

type TestDatabase = ReturnType<typeof createMigratedTestDatabase>

function unused(binding: string) {
  return () => failedRequest(new Error(`${binding} is not used in these tests.`))
}

function testEnv(database: TestDatabase): QueueEnv {
  return {
    DB: d1Binding(database.$client),
    ANALYTICS: { writeDataPoint: () => undefined },
    EMAIL: { send: unused("Email") },
    MEDIA: { delete: unused("R2") },
    STREAM: { video: () => ({ delete: unused("Stream"), update: unused("Stream") }) },
    JOBS: { sendBatch: unused("The jobs queue") },
    PUBLIC_APP_URL: "https://pistonpost.test",
    AUTH_EMAIL_FROM: "PistonPost Staging <auth@transactional.pistonmaster.net>",
    MARKETING_EMAIL_FROM: "PistonPost Updates <updates@transactional.pistonmaster.net>",
    NOTIFICATIONS_EMAIL_FROM: "PistonPost Staging <notifications@transactional.pistonmaster.net>",
    SUPPORT_EMAIL: "support@pistonmaster.net",
    EMAIL_UNSUBSCRIBE_SECRET: "test-unsubscribe-secret-with-enough-length",
    VAPID_PRIVATE_KEY: "test-vapid-private-key",
    VAPID_PUBLIC_KEY: "test-vapid-public-key",
    VAPID_SUBJECT: "mailto:support@pistonmaster.net",
  }
}

function queueBatch(queue: string, message: Message): MessageBatch {
  return {
    queue,
    messages: [message],
    metadata: { metrics: { backlogCount: 1, backlogBytes: 0 } },
    retryAll: () => {
      assert.fail("The consumer settles each message on its own.")
    },
    ackAll: () => {
      assert.fail("The consumer settles each message on its own.")
    },
  }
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
  return { database, env: testEnv(database) }
}

function queueMessage(body: unknown) {
  const acks: string[] = []
  const retryDelays: (number | undefined)[] = []
  const message: Message = {
    id: "message-1",
    timestamp: utcDate("2026-11-01T00:00:00.000Z"),
    body,
    attempts: 5,
    ack: () => {
      acks.push("ack")
    },
    retry: (options?: QueueRetryOptions) => {
      acks.push("retry")
      retryDelays.push(options?.delaySeconds)
    },
  }
  return { acks, retryDelays, message }
}

function outboxRow(database: TestDatabase, id: string) {
  return database.select().from(schema.outbox).where(eq(schema.outbox.id, id)).get()
}

function seedCampaignDelivery(database: TestDatabase) {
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

function deliveryStatus(database: TestDatabase, id: string) {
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

  effectTest("purges each cache tag once and acknowledges the job", () =>
    Effect.gen(function* () {
      const { database, env } = setup()
      const { acks, message } = queueMessage(cacheJob)

      yield* Effect.promise(() => handleQueue(queueBatch("jobs", message), env))

      expect(acks).toEqual(["ack"])
      expect(purgedTags).toEqual([[FEED_CACHE_TAG]])
      expect(outboxRow(database, cacheJob.idempotencyKey)?.completedReason).toBe("delivered")
    }),
  )

  effectTest("retries a failed cache purge after the outbox delay and records the operation", () =>
    Effect.gen(function* () {
      const { database, env } = setup()
      purgeSucceeds = false
      const { acks, message, retryDelays } = queueMessage(cacheJob)

      yield* Effect.promise(() => handleQueue(queueBatch("jobs", message), env))

      expect(acks).toEqual(["retry"])
      expect(retryDelays).toEqual([30])
      const outbox = outboxRow(database, cacheJob.idempotencyKey)
      expect(outbox?.processedAt).toBeNull()
      expect(outbox?.lastError).toBe("cache-invalidation.purge")
    }),
  )

  effectTest("retries an unreadable job after 30 seconds", () =>
    Effect.gen(function* () {
      const { env } = setup()
      const { acks, message, retryDelays } = queueMessage({ version: 1, type: "unknown" })

      yield* Effect.promise(() => handleQueue(queueBatch("jobs", message), env))

      expect(acks).toEqual(["retry"])
      expect(retryDelays).toEqual([30])
    }),
  )
})

describe("dead-letter consumer", () => {
  effectTest("keeps a campaign delivery that was already sent", () =>
    Effect.gen(function* () {
      const { database, env } = setup()
      const job = seedCampaignDelivery(database)
      const completedAt = utcDate("2026-11-01T00:00:00.000Z")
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

      yield* Effect.promise(() => handleQueue(queueBatch("jobs-dead-letter", message), env))

      expect(acks).toEqual(["ack"])
      expect(deliveryStatus(database, job.idempotencyKey)).toBe("sent")
      const outbox = database
        .select()
        .from(schema.outbox)
        .where(eq(schema.outbox.id, job.idempotencyKey))
        .get()
      expect(outbox?.completedReason).toBe("provider-accepted")
      expect(outbox?.deadLetteredAt).toBeNull()
    }),
  )

  effectTest("marks a queued campaign delivery as dead-lettered", () =>
    Effect.gen(function* () {
      const { database, env } = setup()
      const job = seedCampaignDelivery(database)
      const { acks, message } = queueMessage(job)

      yield* Effect.promise(() => handleQueue(queueBatch("jobs-dead-letter", message), env))

      expect(acks).toEqual(["ack"])
      expect(deliveryStatus(database, job.idempotencyKey)).toBe("dead-lettered")
      const outbox = database
        .select()
        .from(schema.outbox)
        .where(eq(schema.outbox.id, job.idempotencyKey))
        .get()
      expect(outbox?.completedReason).toBe("dead-lettered")
      expect(outbox?.deadLetteredAt).toBeInstanceOf(Date)
    }),
  )
})

describe("push delivery", () => {
  const send = mock(() => Effect.void)
  const services = Layer.mergeAll(
    outboxRepositoryLayer,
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
    Layer.succeed(PushTransport, { send }),
  ).pipe(Layer.provideMerge(migratedTestDatabaseLayer))

  effectTest(
    "does not send a push again when marking the subscription fails after the provider accepted it",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        const env = testEnv(database)
        const now = (yield* currentDate).getTime()
        send.mockClear()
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
            createdAt: utcDate(now),
            updatedAt: utcDate(now),
            expiresAt: utcDate(now + 60 * 60 * 1000),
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

        const first = yield* Effect.exit(deliverPushJob(job, env))
        // A queue retry of the same message must not reach the provider again.
        database
          .update(schema.outbox)
          .set({ availableAt: utcDate(0) })
          .where(eq(schema.outbox.id, job.idempotencyKey))
          .run()
        const second = yield* Effect.exit(deliverPushJob(job, env))

        expect(Exit.isSuccess(first)).toBe(true)
        expect(Exit.isSuccess(second)).toBe(true)
        expect(send).toHaveBeenCalledTimes(1)
        const outbox = database
          .select()
          .from(schema.outbox)
          .where(eq(schema.outbox.id, job.idempotencyKey))
          .get()
        expect(outbox?.completedReason).toBe("provider-accepted")
      }),
    { layer: services },
  )
})
