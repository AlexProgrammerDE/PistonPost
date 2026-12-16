import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm"
import { DateTime, Cause, Clock, Effect, Exit } from "effect"

import { type Database, type DatabaseError, query, withDatabase } from "@/db/database-service"
import * as schema from "@/db/schema"
import { runEffectBoundary } from "@/lib/effect-boundary"

import { missingProviderObject } from "./account-media-purge"
import { redactExpiredPreviousEmails } from "./email-change-audit"
import { mediaCleanupJob } from "./jobs"
import { type MaintenanceError, runMaintenanceTasks } from "./maintenance-runner"
import { bindingOperation, type OperationError } from "./operation"
import {
  storeRefreshedVideoDownload,
  synchronizeVideoDownload,
  type VideoDownloadError,
} from "./video-download"

const drainOutbox = Effect.fn("Maintenance.drainOutbox")(function* (env: Cloudflare.Env) {
  const now = yield* DateTime.nowAsDate
  const pending = yield* query("maintenance.drainOutbox", (database) =>
    database
      .select({ payload: schema.outbox.payload })
      .from(schema.outbox)
      .where(
        and(
          isNull(schema.outbox.processedAt),
          isNull(schema.outbox.deadLetteredAt),
          lte(schema.outbox.availableAt, now),
          or(isNull(schema.outbox.leaseExpiresAt), lte(schema.outbox.leaseExpiresAt, now)),
        ),
      )
      .limit(100),
  )
  if (pending.length > 0) {
    yield* bindingOperation("maintenance.drainOutbox", () =>
      env.JOBS.sendBatch(pending.map(({ payload }) => ({ body: payload }))),
    )
  }
})

const redactProcessedLegacyEmailJobs = Effect.fn("Maintenance.redactProcessedLegacyEmailJobs")(
  function* () {
    const legacy = yield* query("maintenance.redactProcessedLegacyEmailJobs", (database) =>
      database
        .select({ id: schema.outbox.id })
        .from(schema.outbox)
        .where(
          and(
            isNotNull(schema.outbox.processedAt),
            sql`json_extract(${schema.outbox.payload}, '$.version') = 1`,
            sql`${schema.outbox.kind} like 'email.%'`,
            sql`coalesce(json_extract(${schema.outbox.payload}, '$.type'), '') <> 'redacted'`,
          ),
        )
        .limit(100),
    )
    if (legacy.length === 0) return
    yield* Effect.forEach(
      legacy,
      ({ id }) =>
        query("maintenance.redactProcessedLegacyEmailJobs", (database) =>
          database
            .update(schema.outbox)
            .set({ payload: { version: 1, type: "redacted", idempotencyKey: id } })
            .where(eq(schema.outbox.id, id)),
        ),
      { concurrency: 4 },
    )
  },
)

const redactEmailChangeAddresses = Effect.fn("Maintenance.redactEmailChangeAddresses")(
  function* () {
    const now = yield* Clock.currentTimeMillis
    yield* query("maintenance.redactEmailChangeAddresses", (database) =>
      redactExpiredPreviousEmails(database, now),
    )
  },
)

const cleanExpiredPushSubscriptions = Effect.fn("Maintenance.cleanExpiredPushSubscriptions")(
  function* () {
    const now = yield* DateTime.nowAsDate
    const expired = yield* query("maintenance.cleanExpiredPushSubscriptions", (database) =>
      database
        .select({ id: schema.pushSubscriptions.id })
        .from(schema.pushSubscriptions)
        .innerJoin(schema.session, eq(schema.session.id, schema.pushSubscriptions.sessionId))
        .where(
          or(
            lte(schema.session.expiresAt, now),
            and(
              isNotNull(schema.pushSubscriptions.expirationTime),
              lte(schema.pushSubscriptions.expirationTime, now),
            ),
          ),
        )
        .limit(100),
    )
    if (expired.length === 0) return
    yield* query("maintenance.cleanExpiredPushSubscriptions", (database) =>
      database.delete(schema.pushSubscriptions).where(
        inArray(
          schema.pushSubscriptions.id,
          expired.map(({ id }) => id),
        ),
      ),
    )
  },
)

export type MaintenanceStatement = { sql: string; params: (string | number | null)[] }

const ABANDONED_MEDIA_AGE_MS = 24 * 60 * 60 * 1000

/**
 * Queues cleanup for day-old uploads that no post or profile will use:
 * - uploads that never finished,
 * - edit uploads that the edit did not keep,
 * - failed uploads, such as a rejected avatar or a failed image in a draft that was posted later.
 * Rows that already have a cleanup job are skipped, so they cannot fill the batch on every run.
 * The statement returns the queued media IDs.
 */
export function abandonedMediaStatement(now: number): MaintenanceStatement {
  return {
    sql: `insert into outbox (id, kind, payload, attempts, available_at, created_at)
      select 'media.cleanup:' || m.id, 'media.cleanup',
        json_object('type', 'media.cleanup', 'idempotencyKey', 'media.cleanup:' || m.id, 'mediaId', m.id),
        0, ?, ?
      from media_assets m
      where m.created_at < ?
        and not exists (select 1 from outbox where id = 'media.cleanup:' || m.id)
        and (m.status in ('pending', 'uploading')
          or (m.status in ('ready', 'failed')
            and json_type(m.provider_metadata, '$.editPostId') = 'text'
            and not exists (select 1 from post_media where media_id = m.id))
          -- A failed upload can never become ready, so nothing can attach it later.
          or (m.status = 'failed'
            and not exists (select 1 from post_media where media_id = m.id)
            and not exists (select 1 from profiles where avatar_media_id = m.id)))
      order by m.created_at, m.id
      limit 100
      on conflict(id) do nothing
      returning json_extract(payload, '$.mediaId') as mediaId`,
    params: [now, now, now - ABANDONED_MEDIA_AGE_MS],
  }
}

const queueAbandonedMedia = Effect.fn("Maintenance.queueAbandonedMedia")(function* (
  env: Cloudflare.Env,
) {
  const now = yield* Clock.currentTimeMillis
  const statement = abandonedMediaStatement(now)
  const queued = yield* query("maintenance.queueAbandonedMedia", (database) =>
    database.$client
      .prepare(statement.sql)
      .bind(...statement.params)
      .all<{ mediaId: string }>(),
  )
  const jobs = queued.results.map(({ mediaId }) => mediaCleanupJob(mediaId))
  // Unsent rows stay pending for the outbox drain.
  if (jobs.length > 0) {
    yield* bindingOperation("maintenance.queueAbandonedMedia", () =>
      env.JOBS.sendBatch(jobs.map((job) => ({ body: job }))),
    )
  }
})

const ABANDONED_DRAFT_AGE_MS = 24 * 60 * 60 * 1000

/**
 * Deletes one draft that nobody touched for a day and queues cleanup for its uploads. Both
 * statements re-check the draft, so a draft that was edited or posted meanwhile stays intact.
 * The first statement returns the queued media IDs. The last statement deletes the post.
 */
export function abandonedDraftStatements(postId: string, now: number): MaintenanceStatement[] {
  const cutoff = now - ABANDONED_DRAFT_AGE_MS
  const abandoned =
    "exists (select 1 from posts where id = ? and status = 'draft' and updated_at < ?)"
  return [
    {
      sql: `insert into outbox (id, kind, payload, attempts, available_at, created_at)
        select 'media.cleanup:' || m.id, 'media.cleanup',
          json_object('type', 'media.cleanup', 'idempotencyKey', 'media.cleanup:' || m.id, 'mediaId', m.id),
          0, ?, ?
        from media_assets m
        where m.status <> 'deleted'
          and (m.id in (select media_id from post_media where post_id = ?)
            or json_extract(m.provider_metadata, '$.postId') = ?)
          and ${abandoned}
        on conflict(id) do nothing
        returning json_extract(payload, '$.mediaId') as mediaId`,
      params: [now, now, postId, postId, postId, cutoff],
    },
    {
      sql: `delete from posts where id = ? and status = 'draft' and updated_at < ?`,
      params: [postId, cutoff],
    },
  ]
}

const removeAbandonedDrafts = Effect.fn("Maintenance.removeAbandonedDrafts")(function* (
  env: Cloudflare.Env,
) {
  const now = yield* DateTime.now
  const drafts = yield* query("maintenance.removeAbandonedDrafts", (database) =>
    database
      .select({ id: schema.posts.id })
      .from(schema.posts)
      .where(
        and(
          eq(schema.posts.status, "draft"),
          lt(
            schema.posts.updatedAt,
            now.pipe(DateTime.subtractDuration(ABANDONED_DRAFT_AGE_MS), DateTime.toDateUtc),
          ),
        ),
      )
      .limit(25),
  )
  const statements = drafts.flatMap(({ id }) => abandonedDraftStatements(id, now.epochMilliseconds))
  if (statements.length === 0) return
  const results = yield* query("maintenance.removeAbandonedDrafts", (database) =>
    database.$client.batch<{ mediaId: string }>(
      statements.map((statement) =>
        database.$client.prepare(statement.sql).bind(...statement.params),
      ),
    ),
  )
  const jobs = results.flatMap(({ results: rows }) =>
    rows.map(({ mediaId }) => mediaCleanupJob(mediaId)),
  )
  // Queues accepts at most 100 messages per batch. Unsent rows stay pending for the outbox drain.
  for (let offset = 0; offset < jobs.length; offset += 100) {
    const batch = jobs.slice(offset, offset + 100)
    yield* bindingOperation("maintenance.removeAbandonedDrafts", () =>
      env.JOBS.sendBatch(batch.map((job) => ({ body: job }))),
    )
  }
})

/** The parts of a Stream video that reconciliation reads. */
export type StreamVideoState = Pick<StreamVideo, "readyToStream" | "duration" | "size"> & {
  status: Pick<StreamVideoStatus, "state">
  input: Pick<StreamVideoInput, "width" | "height">
}

export type StreamVideoLookup = (streamUid: string) => {
  details: () => Promise<StreamVideoState>
  downloads: Pick<StreamScopedDownloads, "generate" | "get">
}

// Only an unfinished upload may change. Cleanup can delete the asset while Stream answers.
function unfinishedVideo(id: string) {
  return and(
    eq(schema.mediaAssets.id, id),
    inArray(schema.mediaAssets.status, ["uploading", "processing"]),
  )
}

const STREAM_CHECKED_AT = sql`json_extract(${schema.mediaAssets.providerMetadata}, '$.streamCheckedAt')`

export const reconcileStreamAssets = Effect.fn("Maintenance.reconcileStreamAssets")(function* (
  streamVideo: StreamVideoLookup,
) {
  // Check the videos that waited longest since their last check first. A video that keeps
  // failing moves to the back, so it cannot hold a slot on every run.
  const pending = yield* query("maintenance.reconcileStream", (database) =>
    database
      .select({ id: schema.mediaAssets.id, streamUid: schema.mediaAssets.streamUid })
      .from(schema.mediaAssets)
      .where(
        and(
          eq(schema.mediaAssets.kind, "video"),
          or(
            eq(schema.mediaAssets.status, "uploading"),
            eq(schema.mediaAssets.status, "processing"),
          ),
        ),
      )
      .orderBy(
        sql`coalesce(${STREAM_CHECKED_AT}, 0)`,
        schema.mediaAssets.createdAt,
        schema.mediaAssets.id,
      )
      .limit(25),
  )
  if (pending.length === 0) return undefined
  const checkedAt = yield* Clock.currentTimeMillis
  // Only the check time changes, so a Stream webhook that lands meanwhile keeps its state.
  yield* query("maintenance.reconcileStream", (database) =>
    database
      .update(schema.mediaAssets)
      .set({
        providerMetadata: sql`json_set(${schema.mediaAssets.providerMetadata}, '$.streamCheckedAt', ${checkedAt})`,
      })
      .where(
        and(
          inArray(
            schema.mediaAssets.id,
            pending.map(({ id }) => id),
          ),
          inArray(schema.mediaAssets.status, ["uploading", "processing"]),
        ),
      ),
  )

  const outcomes = yield* Effect.forEach(
    pending,
    (asset) =>
      Effect.gen(function* () {
        const streamUid = asset.streamUid
        if (!streamUid) return
        const video = yield* bindingOperation("maintenance.reconcileStream", () =>
          streamVideo(streamUid).details(),
        ).pipe(
          Effect.catchIf(
            (error) => missingProviderObject(error.cause),
            () => Effect.undefined,
          ),
        )
        if (!video) {
          // Stream no longer has this video, so it can never finish processing.
          yield* query("maintenance.reconcileStream", (database) =>
            database
              .update(schema.mediaAssets)
              .set({ status: "failed" })
              .where(unfinishedVideo(asset.id)),
          )
          return
        }
        const finalizedAt = video.readyToStream ? yield* DateTime.nowAsDate : undefined
        const failed = video.status.state.toLocaleLowerCase("en-US").includes("error")
        const updated = yield* query("maintenance.reconcileStream", (database) =>
          database
            .update(schema.mediaAssets)
            .set({
              status: video.readyToStream ? "ready" : failed ? "failed" : "processing",
              width: video.input.width || undefined,
              height: video.input.height || undefined,
              duration: video.duration >= 0 ? Math.round(video.duration * 1000) : undefined,
              byteSize: video.size > 0 ? video.size : undefined,
              finalizedAt,
            })
            .where(unfinishedVideo(asset.id))
            .returning({ providerMetadata: schema.mediaAssets.providerMetadata }),
        )
        const row = updated[0]
        if (video.readyToStream && row) {
          const providerMetadata = yield* synchronizeVideoDownload(
            streamVideo(streamUid).downloads,
            row.providerMetadata,
          )
          yield* storeRefreshedVideoDownload(asset.id, providerMetadata)
        }
      }).pipe(Effect.exit),
    { concurrency: 4 },
  )
  // One failing video must not stop the others. Report all failures after the batch.
  let failure: Cause.Cause<Effect.Error<(typeof outcomes)[number]>> | undefined
  for (const outcome of outcomes) {
    if (Exit.isFailure(outcome))
      failure = failure ? Cause.combine(failure, outcome.cause) : outcome.cause
  }
  if (failure) return yield* Effect.failCause(failure)
  return undefined
})

const reconcileStream = Effect.fn("Maintenance.reconcileStream")(function* (env: Cloudflare.Env) {
  yield* reconcileStreamAssets((streamUid) => env.STREAM.video(streamUid))
})

/** Prepares MP4 downloads for ready videos that do not have one yet. */
export const reconcileVideoDownloadAssets = Effect.fn("Maintenance.reconcileVideoDownloadAssets")(
  function* (streamVideo: StreamVideoLookup) {
    const assets = yield* query("maintenance.reconcileVideoDownloads", (database) =>
      database
        .select({
          id: schema.mediaAssets.id,
          streamUid: schema.mediaAssets.streamUid,
          providerMetadata: schema.mediaAssets.providerMetadata,
        })
        .from(schema.mediaAssets)
        .where(
          and(
            eq(schema.mediaAssets.kind, "video"),
            eq(schema.mediaAssets.status, "ready"),
            sql`coalesce(json_extract(${schema.mediaAssets.providerMetadata}, '$.streamDownloadStatus'), '') <> 'ready'`,
          ),
        )
        .limit(25),
    )

    // One failing video must not stop the others. The task still reports each failure.
    yield* runMaintenanceTasks(
      assets.map((asset) => ({
        name: `video-download:${asset.id}`,
        run: Effect.gen(function* () {
          const streamUid = asset.streamUid
          if (!streamUid) return
          const providerMetadata = yield* synchronizeVideoDownload(
            streamVideo(streamUid).downloads,
            asset.providerMetadata,
          )
          yield* storeRefreshedVideoDownload(asset.id, providerMetadata)
        }),
      })),
    )
  },
)

const reconcileVideoDownloads = Effect.fn("Maintenance.reconcileVideoDownloads")(function* (
  env: Cloudflare.Env,
) {
  yield* reconcileVideoDownloadAssets((streamUid) => env.STREAM.video(streamUid))
})

const cleanStagingObjects = Effect.fn("Maintenance.cleanStagingObjects")(function* (
  env: Cloudflare.Env,
) {
  let cursor: string | undefined
  while (true) {
    const pageCursor = cursor
    const listed = yield* bindingOperation("maintenance.staging.list", () =>
      env.MEDIA.list({ prefix: "staging/", cursor: pageCursor, limit: 100 }),
    )
    const now = yield* Clock.currentTimeMillis
    const stale = listed.objects.filter(
      (object) => object.uploaded.getTime() < now - 24 * 60 * 60 * 1000,
    )
    if (stale.length > 0)
      yield* bindingOperation("maintenance.staging.delete", () =>
        env.MEDIA.delete(stale.map(({ key }) => key)),
      )
    if (!listed.truncated) return
    cursor = listed.cursor
  }
})

const runMaintenance = Effect.fn("Maintenance.runMaintenance")(function* (env: Cloudflare.Env) {
  // Each task runs on its own D1 session.
  const task = (
    name: string,
    run: Effect.Effect<
      void,
      DatabaseError | OperationError | VideoDownloadError | MaintenanceError,
      Database
    >,
  ) => ({ name, run: run.pipe(withDatabase(env.DB)) })
  yield* runMaintenanceTasks([
    task("outbox", drainOutbox(env)),
    task("legacy-email", redactProcessedLegacyEmailJobs()),
    task("email-change-addresses", redactEmailChangeAddresses()),
    task("push-subscriptions", cleanExpiredPushSubscriptions()),
    task("abandoned-media", queueAbandonedMedia(env)),
    task("abandoned-drafts", removeAbandonedDrafts(env)),
    task("stream", reconcileStream(env)),
    task("video-downloads", reconcileVideoDownloads(env)),
    { name: "staging", run: cleanStagingObjects(env) },
  ])
})

export function handleScheduled(_controller: ScheduledController, env: Cloudflare.Env) {
  return runEffectBoundary(runMaintenance(env))
}
