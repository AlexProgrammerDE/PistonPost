import { Effect, Schema } from "effect"

import { mediaCleanupJob, type InternalJob } from "@/server/jobs"

export type Statement = { sql: string; params: (string | number | null)[] }

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** Encodes a JSON statement parameter. Statement values are plain data, so a failure is a defect. */
export function jsonParam(value: unknown) {
  return encodeJson(value).pipe(Effect.orDie)
}

type AuditEvent = {
  id: string
  actorId: string
  action: string
  entityType: string
  entityId: string
  metadata: Record<string, string | number | boolean | null>
}

const outboxGuard = "exists (select 1 from outbox where id = ?)"

function claimInvalidation(postCondition: string) {
  return `insert into outbox (id, kind, payload, attempts, available_at, created_at)
    select ?, ?, ?, 0, ?, ? from posts p where ${postCondition}`
}

function invalidationParams(invalidate: InternalJob, now: number) {
  return jsonParam(invalidate).pipe(
    Effect.map((payload) => [invalidate.idempotencyKey, invalidate.type, payload, now, now]),
  )
}

/** Writes an audit event only when the guarded change claimed its outbox row. */
export const guardedAuditStatement = Effect.fn("guardedAuditStatement")(function* (
  event: AuditEvent,
  guardId: string,
  now: number,
) {
  const metadata = yield* jsonParam(event.metadata)
  const statement: Statement = {
    sql: `insert into audit_events (id, actor_id, action, entity_type, entity_id, metadata, created_at)
      select ?, ?, ?, ?, ?, ?, ? where ${outboxGuard}`,
    params: [
      event.id,
      event.actorId,
      event.action,
      event.entityType,
      event.entityId,
      metadata,
      now,
      guardId,
    ],
  }
  return statement
})

type PostPublish = { id: string; version: number; authorId: string }

/**
 * The cache invalidation claim succeeds only for the expected draft version.
 * The status change runs in the same batch and depends on that claim.
 * The last statement is the status change.
 */
export const postPublishStatements = Effect.fn("postPublishStatements")(function* (
  input: PostPublish,
  invalidate: InternalJob,
  now: number,
) {
  const claimParams = yield* invalidationParams(invalidate, now)
  const statements: Statement[] = [
    {
      // Every attached file must still be ready and must not have a cleanup queued, which a
      // cancelled upload can get after the check before this batch.
      sql: claimInvalidation(
        `p.id = ? and p.author_id = ? and p.version = ? and p.status = 'draft'
          and not exists (
            select 1 from post_media pm join media_assets m on m.id = pm.media_id
            where pm.post_id = p.id and (m.status != 'ready'
              or exists (select 1 from outbox where id = 'media.cleanup:' || m.id))
          )`,
      ),
      params: [...claimParams, input.id, input.authorId, input.version],
    },
    {
      sql: `update posts set status = 'published', published_at = ?, updated_at = ?, version = version + 1
        where id = ? and version = ? and status = 'draft' and ${outboxGuard}`,
      params: [now, now, input.id, input.version, invalidate.idempotencyKey],
    },
  ]
  return statements
})

type PostDelete = {
  id: string
  version: number
  actorId: string
  mediaIds: readonly string[]
  audit: AuditEvent | null
}

/**
 * Soft deletes a post and removes its comments, hearts, and tags in one atomic batch.
 * Every follow-up depends on the invalidation claim, which only succeeds for the
 * expected version of a post that the actor may delete. The last statement is the
 * status change.
 */
export const postDeleteStatements = Effect.fn("postDeleteStatements")(function* (
  input: PostDelete,
  invalidate: InternalJob,
  now: number,
) {
  const guardId = invalidate.idempotencyKey
  const claimParams = yield* invalidationParams(invalidate, now)
  const cleanupJobs = yield* Effect.forEach(
    input.mediaIds,
    (mediaId) => {
      const job = mediaCleanupJob(mediaId)
      return jsonParam(job).pipe(Effect.map((payload) => ({ job, payload })))
    },
    { concurrency: 1 },
  )
  const audit = input.audit ? yield* guardedAuditStatement(input.audit, guardId, now) : null
  const statements: Statement[] = [
    {
      sql: claimInvalidation(
        `p.id = ? and p.version = ? and p.status != 'deleted'
          and (p.author_id = ? or exists (select 1 from user where id = ? and role = 'admin'))`,
      ),
      params: [...claimParams, input.id, input.version, input.actorId, input.actorId],
    },
    {
      sql: `delete from comments where post_id = ? and ${outboxGuard}`,
      params: [input.id, guardId],
    },
    {
      sql: `delete from reactions where post_id = ? and ${outboxGuard}`,
      params: [input.id, guardId],
    },
    {
      sql: `delete from post_tags where post_id = ? and ${outboxGuard}`,
      params: [input.id, guardId],
    },
    ...cleanupJobs.map(({ job, payload }) => ({
      sql: `insert into outbox (id, kind, payload, attempts, available_at, created_at)
          select ?, ?, ?, 0, ?, ? where ${outboxGuard}
          on conflict(id) do nothing`,
      params: [job.idempotencyKey, job.type, payload, now, now, guardId],
    })),
    ...(audit ? [audit] : []),
    {
      sql: `update posts set status = 'deleted', deleted_at = ?, updated_at = ?, version = version + 1
        where id = ? and version = ? and status != 'deleted' and ${outboxGuard}`,
      params: [now, now, input.id, input.version, guardId],
    },
  ]
  return statements
})
