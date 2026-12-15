import { cache } from "cloudflare:workers"
import { and, eq, isNull } from "drizzle-orm"
import { DateTime, Cause, Effect, Result, Exit, Layer, Option, Predicate, Schema } from "effect"

import type { D1DatabaseClient } from "@/db/d1-database"
import { batch as databaseBatch, Database, query, withDatabase } from "@/db/database-service"
import * as schema from "@/db/schema"
import { decodeEmailQueueJob, type EmailDeliveryJob } from "@/email/jobs"
import { cloudflareEmailTransportLayer, deliverEmail, EmailRenderer } from "@/email/transport"
import { runEffectBoundary } from "@/lib/effect-boundary"
import { decodePushDeliveryJob, type PushDeliveryJob } from "@/push/jobs"
import { PushTransport, webPushTransportLayer } from "@/push/transport"
import { logError } from "@/server/error-log"

import { missingProviderObject } from "./account-media-purge"
import { mediaCacheTag } from "./cache-tags"
import { deadLetterMetadata } from "./dead-letter"
import { requireEmailBinding } from "./email-binding"
import { readUnsubscribeKeyring } from "./email-config"
import { EmailJobResolver, emailJobResolverLayer } from "./email-job-resolver"
import { internalJobSchema, type InternalJob } from "./jobs"
import { mediaAttachedToLivePost, settleMediaCleanupInUse, syncPostVideoAccess } from "./media-jobs"
import { bindingOperation, OperationError } from "./operation"
import { writeOperationalEvent } from "./operational-events"
import { OutboxRepository, outboxRepositoryLayer } from "./outbox-repository"
import {
  deliverProductBatch,
  productBatchStoreLayer,
  productBatchDispatchLayer,
} from "./product-batch"
import { PushJobResolver, pushJobResolverLayer } from "./push-job-resolver"
import { QueueDeliveryError, queueFailure, withOutboxClaim } from "./queue-job"

/** The bindings and variables that the queue consumer uses. */
export type QueueEnv = Pick<
  Cloudflare.Env,
  | "ANALYTICS"
  | "AUTH_EMAIL_FROM"
  | "DB"
  | "EMAIL"
  | "EMAIL_UNSUBSCRIBE_SECRET"
  | "MARKETING_EMAIL_FROM"
  | "NOTIFICATIONS_EMAIL_FROM"
  | "PUBLIC_APP_URL"
  | "SUPPORT_EMAIL"
  | "VAPID_PRIVATE_KEY"
  | "VAPID_PUBLIC_KEY"
  | "VAPID_SUBJECT"
> &
  Readonly<{
    MEDIA: Pick<R2Bucket, "delete">
    STREAM: { video: (id: string) => Pick<StreamVideoHandle, "delete" | "update"> }
    JOBS: Pick<Cloudflare.Env["JOBS"], "sendBatch">
  }>

/** Fails with the caller's operation name, so the outbox records which purge failed. */
const purgeCacheTags = Effect.fn("Queue.purgeCacheTags")(function* (
  operation: string,
  tags: readonly string[],
) {
  yield* bindingOperation(operation, () => cache.purge({ tags: [...new Set(tags)] })).pipe(
    Effect.filterOrFail(
      (result) => result.success,
      () => OperationError.make({ operation, cause: "Workers Cache purge failed." }),
    ),
  )
})

const readSecret = Effect.fn("Queue.readSecret")(function* (
  secret: string | SecretsStoreSecret,
  name: string,
) {
  const operation = `queue.secret.${name}`
  const value = (
    typeof secret === "string" ? secret : yield* bindingOperation(operation, () => secret.get())
  ).trim()
  if (!value) return yield* OperationError.make({ operation, cause: "Secret binding is empty." })
  return value
})

const deliverInternalJob = Effect.fn("Queue.deliverInternalJob")(function* (
  job: InternalJob,
  env: QueueEnv,
) {
  return yield* withOutboxClaim(job, (claim) =>
    Effect.gen(function* () {
      const outbox = yield* OutboxRepository
      const asset =
        job.type === "media.cleanup"
          ? yield* query("media-cleanup.find", (database) =>
              database
                .select({
                  id: schema.mediaAssets.id,
                  kind: schema.mediaAssets.kind,
                  r2Key: schema.mediaAssets.r2Key,
                  streamUid: schema.mediaAssets.streamUid,
                  status: schema.mediaAssets.status,
                })
                .from(schema.mediaAssets)
                .where(eq(schema.mediaAssets.id, job.mediaId))
                .get(),
            )
          : undefined
      if (asset?.kind === "avatar" && asset.status !== "deleted") {
        const currentAvatar = yield* query("media-cleanup.avatar", (database) =>
          database
            .select({ userId: schema.profiles.userId })
            .from(schema.profiles)
            .where(eq(schema.profiles.avatarMediaId, asset.id))
            .get(),
        )
        if (currentAvatar)
          return yield* QueueDeliveryError.make({
            operation: "media-current-avatar",
            retryAfterSeconds: 30,
          })
      }
      if (
        job.type === "media.cleanup" &&
        asset &&
        asset.status !== "deleted" &&
        (yield* mediaAttachedToLivePost(asset.id))
      ) {
        yield* settleMediaCleanupInUse(job.idempotencyKey, claim.attempt)
        return undefined
      }
      return yield* Effect.gen(function* () {
        if (job.type === "media.cleanup") {
          if (asset && asset.status !== "deleted") {
            const { r2Key, streamUid } = asset
            if (r2Key) yield* bindingOperation("media-cleanup.r2", () => env.MEDIA.delete(r2Key))
            if (streamUid)
              yield* bindingOperation("media-cleanup.stream", () =>
                env.STREAM.video(streamUid).delete(),
              ).pipe(
                // A replay after Stream accepted the delete finds the video already gone.
                Effect.catchIf(
                  (error) => missingProviderObject(error.cause),
                  () => Effect.void,
                ),
              )
            const deletedAt = yield* DateTime.nowAsDate
            yield* databaseBatch("media-cleanup.delete-record", (database) => [
              database.delete(schema.postMedia).where(eq(schema.postMedia.mediaId, asset.id)),
              database
                .update(schema.mediaAssets)
                .set({ status: "deleted", deletedAt })
                .where(eq(schema.mediaAssets.id, asset.id)),
            ])
          }
          yield* purgeCacheTags("media-cleanup.cache", [mediaCacheTag(job.mediaId)])
          yield* outbox.complete(job.idempotencyKey, claim.attempt, "delivered")
        } else if (job.type === "media.video-access") {
          const reason = yield* syncPostVideoAccess(job.postId, (uid, required) =>
            env.STREAM.video(uid).update({ requireSignedURLs: required }),
          )
          yield* outbox.complete(job.idempotencyKey, claim.attempt, reason)
        } else {
          yield* purgeCacheTags("cache-invalidation.purge", job.tags)
          yield* outbox.complete(job.idempotencyKey, claim.attempt, "delivered")
        }
      }).pipe(Effect.uninterruptible)
    }),
  )
})

const deliverEmailJob = Effect.fn("Queue.deliverEmailJob")(function* (
  job: EmailDeliveryJob,
  env: QueueEnv,
) {
  return yield* withOutboxClaim(job, (claim) =>
    Effect.gen(function* () {
      const outbox = yield* OutboxRepository
      const resolver = yield* EmailJobResolver
      const operation = Effect.gen(function* () {
        const resolved = yield* resolver.resolve(job)
        if (Predicate.isTagged(resolved, "Skip")) {
          if (job.type === "email.product") {
            yield* outbox.completeProduct(
              job.idempotencyKey,
              claim.attempt,
              resolved.reason,
              "skipped",
            )
          } else {
            yield* outbox.complete(job.idempotencyKey, claim.attempt, resolved.reason)
          }
          return undefined
        }
        return yield* Effect.gen(function* () {
          const delivery = yield* deliverEmail({
            content: resolved.content,
            to: resolved.to,
            from:
              resolved.channel === "authentication"
                ? env.AUTH_EMAIL_FROM
                : resolved.channel === "marketing"
                  ? env.MARKETING_EMAIL_FROM
                  : env.NOTIFICATIONS_EMAIL_FROM,
            replyTo: env.SUPPORT_EMAIL,
            idempotencyKey: job.idempotencyKey,
          }).pipe(
            Effect.as({ _tag: "Accepted" } as const),
            Effect.catchTag("EmailDeliveryError", (error) =>
              error.retryable
                ? Effect.fail(error)
                : Effect.succeed({ _tag: "Rejected", reason: error.code } as const),
            ),
          )
          if (Predicate.isTagged(delivery, "Rejected")) {
            const reason = `provider-${delivery.reason.toLowerCase()}`
            // Suppression is an expected outcome. Any other permanent rejection points at a bad
            // payload or sending setup, and it no longer reaches the dead-letter queue.
            if (delivery.reason !== "E_RECIPIENT_SUPPRESSED") {
              yield* logError("email.delivery-rejected", {
                jobType: job.type,
                code: delivery.reason,
              })
            }
            if (job.type === "email.product") {
              yield* outbox.completeProduct(job.idempotencyKey, claim.attempt, reason, "skipped")
            } else {
              yield* outbox.complete(job.idempotencyKey, claim.attempt, reason)
            }
            return
          }
          if (job.type === "email.product") {
            yield* outbox.completeProduct(
              job.idempotencyKey,
              claim.attempt,
              "provider-accepted",
              "sent",
            )
          } else {
            yield* outbox.complete(job.idempotencyKey, claim.attempt, "provider-accepted")
          }
        }).pipe(Effect.uninterruptible)
      })

      yield* operation
    }),
  )
})

export const deliverPushJob = Effect.fn("Queue.deliverPushJob")(function* (
  job: PushDeliveryJob,
  env: QueueEnv,
) {
  return yield* withOutboxClaim(job, (claim) =>
    Effect.gen(function* () {
      const outbox = yield* OutboxRepository
      const resolver = yield* PushJobResolver
      const transport = yield* PushTransport
      const operation = Effect.gen(function* () {
        const resolved = yield* resolver
          .resolve(job)
          .pipe(
            Effect.mapError(() =>
              QueueDeliveryError.make({ operation: "push-resolution", retryAfterSeconds: 30 }),
            ),
          )
        if (Predicate.isTagged(resolved, "Skip")) {
          yield* outbox.complete(job.idempotencyKey, claim.attempt, resolved.reason)
          yield* Effect.sync(() => {
            writeOperationalEvent(env, "push.delivery", [job.type, "skipped", resolved.reason])
          })
          return undefined
        }

        return yield* Effect.gen(function* () {
          const outcome = yield* transport.send(resolved.target, resolved.payload).pipe(
            Effect.as("accepted" as const),
            Effect.catchTags({
              PushSubscriptionExpired: () => Effect.succeed("expired" as const),
              PushRateLimited: (error) =>
                Effect.fail(
                  QueueDeliveryError.make({
                    operation: "push-rate-limited",
                    retryAfterSeconds: error.retryAfterSeconds,
                  }),
                ),
              PushDeliveryError: (error) =>
                error.retryable
                  ? Effect.fail(
                      QueueDeliveryError.make({
                        operation: `push-${error.code}`,
                        retryAfterSeconds: 30,
                      }),
                    )
                  : Effect.succeed("rejected" as const),
            }),
          )

          if (outcome === "accepted") {
            const now = yield* DateTime.nowAsDate
            // The provider already accepted the push. A retry would send it again, so this
            // bookkeeping write must not fail the job.
            yield* query("push-mark-success", (database) =>
              database
                .update(schema.pushSubscriptions)
                .set({ lastSuccessAt: now, updatedAt: now })
                .where(eq(schema.pushSubscriptions.id, job.subscriptionId)),
            ).pipe(Effect.catch(() => logError("push.mark-success-failed", { jobType: job.type })))
            yield* outbox.complete(job.idempotencyKey, claim.attempt, "provider-accepted")
          } else if (outcome === "expired") {
            yield* query("push-remove-subscription", (database) =>
              database
                .delete(schema.pushSubscriptions)
                .where(eq(schema.pushSubscriptions.id, job.subscriptionId)),
            ).pipe(Effect.mapError(queueFailure("push-remove-subscription")))
            yield* outbox.complete(job.idempotencyKey, claim.attempt, "subscription-expired")
          } else {
            yield* outbox.complete(job.idempotencyKey, claim.attempt, "provider-rejected")
          }
          yield* Effect.sync(() => {
            writeOperationalEvent(env, "push.delivery", [job.type, outcome])
          })
        }).pipe(Effect.uninterruptible)
      })

      yield* operation
    }),
  )
})

const processQueueBody = Effect.fn("Queue.processBody")(function* (body: unknown, env: QueueEnv) {
  const internal = Schema.decodeUnknownResult(internalJobSchema, { errors: "all" })(body)
  if (Result.isSuccess(internal)) {
    yield* deliverInternalJob(internal.success, env)
  } else {
    const push = decodePushDeliveryJob(body)
    if (Result.isSuccess(push)) {
      yield* deliverPushJob(push.success, env)
    } else {
      const decoded = decodeEmailQueueJob(body)
      if (Result.isFailure(decoded)) {
        return yield* QueueDeliveryError.make({ operation: "invalid-job", retryAfterSeconds: 30 })
      }
      const job = decoded.success
      if (job.type === "email.product-batch") {
        yield* deliverProductBatch(job)
      } else {
        yield* deliverEmailJob(job, env)
      }
    }
  }
  return undefined
})

function originalOutboxId(body: unknown) {
  const internal = Schema.decodeUnknownResult(internalJobSchema, { errors: "all" })(body)
  if (Result.isSuccess(internal)) return internal.success.idempotencyKey
  const email = decodeEmailQueueJob(body)
  if (Result.isSuccess(email)) return email.success.idempotencyKey
  const push = decodePushDeliveryJob(body)
  if (Result.isSuccess(push)) return push.success.idempotencyKey
  if (
    typeof body === "object" &&
    body !== null &&
    "version" in body &&
    body.version === 1 &&
    "type" in body &&
    typeof body.type === "string" &&
    body.type.startsWith("email.") &&
    "idempotencyKey" in body &&
    typeof body.idempotencyKey === "string" &&
    body.idempotencyKey.length <= 256
  ) {
    return body.idempotencyKey
  }
  return null
}

function isLegacyEmailJob(body: unknown) {
  return (
    typeof body === "object" &&
    body !== null &&
    "version" in body &&
    body.version === 1 &&
    "type" in body &&
    typeof body.type === "string" &&
    body.type.startsWith("email.")
  )
}

const handleDeadLetter = Effect.fn("handleDeadLetter")(function* (
  batch: MessageBatch,
  env: QueueEnv,
) {
  yield* Effect.forEach(
    batch.messages,
    (message) =>
      Effect.gen(function* () {
        const metadata = deadLetterMetadata(batch.queue, message)
        const originalId = originalOutboxId(message.body)
        const redactLegacy = isLegacyEmailJob(message.body)
        const now = yield* DateTime.nowAsDate
        const insertDeadLetter = (database: D1DatabaseClient) =>
          database
            .insert(schema.outbox)
            .values({
              id: `dead-letter:${message.id}`,
              kind: "dead-letter",
              payload: metadata,
              attempts: message.attempts,
              processedAt: now,
              completedReason: "dead-letter-recorded",
              lastError: "Queue retries exhausted.",
            })
            .onConflictDoNothing()
        if (originalId) {
          yield* databaseBatch("handleDeadLetter", (database) => [
            insertDeadLetter(database),
            database
              .update(schema.outbox)
              .set({
                deadLetteredAt: now,
                leaseExpiresAt: null,
                completedReason: "dead-lettered",
                lastError: "Queue retries exhausted.",
                ...(redactLegacy
                  ? {
                      payload: {
                        version: 1,
                        type: "redacted",
                        idempotencyKey: originalId,
                      },
                    }
                  : {}),
              })
              .where(and(eq(schema.outbox.id, originalId), isNull(schema.outbox.processedAt))),
            database
              .update(schema.emailCampaignDeliveries)
              .set({ status: "dead-lettered", completedAt: now })
              // A sent or skipped delivery is final. Its message can still reach the dead-letter
              // queue when the queue lost the ack after the outbox row was settled.
              .where(
                and(
                  eq(schema.emailCampaignDeliveries.id, originalId),
                  eq(schema.emailCampaignDeliveries.status, "queued"),
                ),
              ),
          ])
        } else {
          yield* query("handleDeadLetter", insertDeadLetter)
        }
        writeOperationalEvent(
          env,
          "dead-letter.received",
          [metadata.originalType],
          [metadata.attempts],
        )
        yield* logError("queue.dead-letter", {
          messageId: metadata.messageId,
          originalType: metadata.originalType,
          attempts: metadata.attempts,
        })
        message.ack()
      }).pipe(Effect.uninterruptible, withDatabase(env.DB)),
    { concurrency: 4 },
  )
})

const deliverQueueBatch = Effect.fn("Queue.deliverBatch")(function* (
  batch: MessageBatch,
  env: QueueEnv,
) {
  // Messages in one batch share one secret read. A failed read fails every push in the batch.
  const vapidPrivateKey = yield* Effect.cached(
    readSecret(env.VAPID_PRIVATE_KEY, "VAPID_PRIVATE_KEY"),
  )
  const unsubscribeSecret = readUnsubscribeKeyring(env.EMAIL_UNSUBSCRIBE_SECRET).pipe(
    Effect.mapBoth({
      onFailure: (cause) => OperationError.make({ operation: "queue.unsubscribe-secret", cause }),
      onSuccess: (keyring) => keyring.current,
    }),
  )
  yield* Effect.forEach(
    batch.messages,
    (message) => {
      // Every database read and write for this message shares one D1 session.
      const session = Database.layer(env.DB)
      const layer = Layer.mergeAll(
        Layer.provideMerge(
          Layer.mergeAll(
            outboxRepositoryLayer,
            productBatchStoreLayer,
            emailJobResolverLayer({ baseURL: env.PUBLIC_APP_URL, unsubscribeSecret }),
            pushJobResolverLayer,
          ),
          session,
        ),
        productBatchDispatchLayer((jobs) => env.JOBS.sendBatch(jobs.map((body) => ({ body })))),
        webPushTransportLayer({
          subject: env.VAPID_SUBJECT,
          publicKey: env.VAPID_PUBLIC_KEY,
          privateKey: vapidPrivateKey,
        }),
        EmailRenderer.layer,
        Layer.unwrap(requireEmailBinding(env).pipe(Effect.map(cloudflareEmailTransportLayer))),
      )
      return processQueueBody(message.body, env).pipe(
        Effect.exit,
        Effect.tap((exit) =>
          Effect.sync(() => {
            if (Exit.isSuccess(exit)) {
              message.ack()
              return
            }
            const failure = Cause.findErrorOption(exit.cause)
            const delaySeconds = Option.match(failure, {
              onNone: () => 30,
              onSome: (error) =>
                Schema.is(QueueDeliveryError)(error) ? error.retryAfterSeconds : 30,
            })
            message.retry({ delaySeconds })
          }),
        ),
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- Each message gets its own D1 session, so its services are built per message.
        Effect.provide(layer),
      )
    },
    { concurrency: 4 },
  )
})

/** Queue consumer entry point. Each batch runs as one Effect. */
export function handleQueue(batch: MessageBatch, env: QueueEnv) {
  return batch.queue.endsWith("-dead-letter")
    ? runEffectBoundary(handleDeadLetter(batch, env))
    : runEffectBoundary(deliverQueueBatch(batch, env))
}
