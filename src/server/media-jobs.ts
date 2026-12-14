import { and, eq, inArray, isNotNull } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

import { bannedAccount } from "@/db/account-ban"
import { databaseOperation } from "@/db/database-service"
import * as schema from "@/db/schema"

import { missingProviderObject } from "./account-media-purge"
import { bindingOperation } from "./operation"
import { outboxOwnerCondition } from "./outbox-repository"

type Database = BaseSQLiteDatabase<"sync" | "async", unknown, typeof schema>

export type UpdateVideoAccess = (streamUid: string, requireSignedURLs: boolean) => Promise<unknown>

/** Posts in these states keep their media. A moderated post can still be restored. */
const LIVE_POST_STATUSES = ["published", "moderated"] as const

/**
 * Applies the post's current visibility to its Stream videos: signed URLs are required while the
 * post is hidden by moderation or its author is banned. Reading the state when the job runs makes
 * replays and out-of-order hide, restore, ban and unban jobs converge on the latest decision.
 */
export const syncPostVideoAccess = Effect.fn("Media.syncPostVideoAccess")(function* (
  database: Database,
  postId: string,
  updateVideoAccess: UpdateVideoAccess,
) {
  const post = yield* databaseOperation("video-access.post", () =>
    database
      .select({
        status: schema.posts.status,
        authorBanned: bannedAccount(schema.posts.authorId),
      })
      .from(schema.posts)
      .where(eq(schema.posts.id, postId))
      .get(),
  )
  if (!post || (post.status !== "published" && post.status !== "moderated"))
    return "post-unavailable"
  const requireSignedURLs = post.status === "moderated" || post.authorBanned
  const videos = yield* databaseOperation("video-access.videos", () =>
    database
      .select({ streamUid: schema.mediaAssets.streamUid })
      .from(schema.postMedia)
      .innerJoin(schema.mediaAssets, eq(schema.mediaAssets.id, schema.postMedia.mediaId))
      .where(and(eq(schema.postMedia.postId, postId), isNotNull(schema.mediaAssets.streamUid))),
  )
  yield* Effect.forEach(
    videos.flatMap(({ streamUid }) => (streamUid ? [streamUid] : [])),
    (streamUid) =>
      bindingOperation("video-access.update", () =>
        updateVideoAccess(streamUid, requireSignedURLs),
      ).pipe(
        // A video that Stream already removed cannot be played either way.
        Effect.catchIf(
          ({ cause }) => missingProviderObject(cause),
          () => Effect.void,
        ),
      ),
    { concurrency: 4 },
  )
  return requireSignedURLs ? "signed-urls-required" : "public-playback"
})

/** Cleanup must not remove media that a live post shows, even if the job was queued earlier. */
export function mediaAttachedToLivePost(database: Database, mediaId: string) {
  return databaseOperation("media-cleanup.attached", () =>
    database
      .select({ postId: schema.postMedia.postId })
      .from(schema.postMedia)
      .innerJoin(schema.posts, eq(schema.posts.id, schema.postMedia.postId))
      .where(
        and(
          eq(schema.postMedia.mediaId, mediaId),
          inArray(schema.posts.status, LIVE_POST_STATUSES),
        ),
      )
      .get(),
  ).pipe(Effect.map((row) => row !== undefined))
}

/**
 * Settles a cleanup that found its media on a live post by removing its outbox row. Every media
 * item has one fixed cleanup key and every enqueue skips an existing row, so a completed row would
 * make the cleanup that a later post deletion or edit queues look done. Only the claiming attempt
 * may remove the row.
 */
export function settleMediaCleanupInUse(database: Database, id: string, attempt: number) {
  return databaseOperation("media-cleanup.in-use", () =>
    database.delete(schema.outbox).where(outboxOwnerCondition(id, attempt)),
  ).pipe(Effect.asVoid)
}

/** Posts by this author whose Stream videos follow the author's ban state. */
export function authorVideoPostIds(database: Database, authorId: string) {
  return databaseOperation("video-access.author-posts", () =>
    database
      .selectDistinct({ postId: schema.posts.id })
      .from(schema.posts)
      .innerJoin(schema.postMedia, eq(schema.postMedia.postId, schema.posts.id))
      .innerJoin(schema.mediaAssets, eq(schema.mediaAssets.id, schema.postMedia.mediaId))
      .where(
        and(
          eq(schema.posts.authorId, authorId),
          inArray(schema.posts.status, LIVE_POST_STATUSES),
          isNotNull(schema.mediaAssets.streamUid),
        ),
      ),
  ).pipe(Effect.map((rows) => rows.map(({ postId }) => postId)))
}
