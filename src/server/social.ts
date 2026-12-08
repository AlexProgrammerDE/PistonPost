import { createServerFn } from "@tanstack/react-start"
import { getRequestHeaders } from "@tanstack/react-start/server"
import { and, desc, eq, lt, or } from "drizzle-orm"
import { DateTime, Schema, Effect, Option } from "effect"

import { notBannedAccount } from "@/db/account-ban"
import { createD1Database } from "@/db/d1-database"
import { countPostHearts, listViewerFeedHeartPostIds } from "@/db/public-read-model"
import { listActivePushSubscriptionIds } from "@/db/push-subscription-queries"
import * as schema from "@/db/schema"
import { commentInputSchema } from "@/domain/validation"
import { commentEmailJob, replyEmailJob } from "@/email/jobs"
import { FEED_HEART_BATCH_SIZE } from "@/lib/feed-heart-state"
import { serverFunctionValidator } from "@/lib/server-function-error"
import { randomUuid } from "@/lib/server-uuid"
import { commentPushJob, replyPushJob, type PushDeliveryJob } from "@/push/jobs"
import { createRequestAuthEffect } from "@/server/auth"
import { bindingOperation } from "@/server/operation"
import { runRequestEffect } from "@/server/request-effect"
import {
  forbiddenFailure,
  invalidInputFailure,
  notFoundFailure,
  rateLimitedFailure,
} from "@/server/server-function-failure"
import { authenticatedServerFunctionMiddleware } from "@/server/server-function-middleware"

const commentCursorSchema = Schema.fromJsonString(
  Schema.Struct({ createdAt: Schema.Finite, id: Schema.String }),
)

function encodeCommentCursor(createdAt: Date, id: string) {
  return Schema.encodeEffect(commentCursorSchema)({ createdAt: createdAt.getTime(), id }).pipe(
    Effect.map((json) => btoa(json)),
    Effect.orDie,
  )
}

function decodeCommentCursor(cursor: string | undefined) {
  if (!cursor) return null
  try {
    const value = Schema.decodeOption(commentCursorSchema)(atob(cursor))
    if (Option.isNone(value)) return null
    return {
      createdAt: DateTime.toDateUtc(DateTime.makeUnsafe(value.value.createdAt)),
      id: value.value.id,
    }
  } catch {
    return null
  }
}

const optionalViewer = Effect.fn("optionalViewer")(function* (
  context: Parameters<typeof createRequestAuthEffect>[0],
) {
  const auth = yield* createRequestAuthEffect(context)
  return yield* bindingOperation("viewer.session", () =>
    auth.api.getSession({ headers: getRequestHeaders() }),
  )
})

export const getDiscussion = createServerFn({ method: "GET" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        postId: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)),
        cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
        limit: Schema.Finite.check(Schema.isInt())
          .check(Schema.isGreaterThanOrEqualTo(1))
          .check(Schema.isLessThanOrEqualTo(50))
          .pipe(Schema.withDecodingDefaultType(Effect.succeed(25))),
      }),
    ),
  )
  .handler(({ context, data }) =>
    runRequestEffect(
      Effect.gen(function* () {
        const database = createD1Database(context.env.DB)
        const post = yield* bindingOperation("getDiscussion.post", () =>
          database
            .select({ id: schema.posts.id, status: schema.posts.status })
            .from(schema.posts)
            .where(and(eq(schema.posts.id, data.postId), notBannedAccount(schema.posts.authorId)))
            .get(),
        )
        if (post?.status !== "published") {
          return yield* notFoundFailure("The post was not found.")
        }
        const cursor = decodeCommentCursor(data.cursor)
        const rows = yield* bindingOperation("getDiscussion.rows", () =>
          database
            .select({
              id: schema.comments.id,
              content: schema.comments.content,
              createdAt: schema.comments.createdAt,
              updatedAt: schema.comments.updatedAt,
              authorId: schema.comments.authorId,
              parentId: schema.comments.parentId,
              authorName: schema.user.name,
              authorImage: schema.user.image,
              authorUsername: schema.profiles.username,
            })
            .from(schema.comments)
            .innerJoin(schema.user, eq(schema.user.id, schema.comments.authorId))
            .innerJoin(schema.profiles, eq(schema.profiles.userId, schema.comments.authorId))
            .where(
              and(
                eq(schema.comments.postId, post.id),
                eq(schema.comments.status, "published"),
                notBannedAccount(schema.comments.authorId),
                ...(cursor
                  ? [
                      or(
                        lt(schema.comments.createdAt, cursor.createdAt),
                        and(
                          eq(schema.comments.createdAt, cursor.createdAt),
                          lt(schema.comments.id, cursor.id),
                        ),
                      ),
                    ]
                  : []),
              ),
            )
            .orderBy(desc(schema.comments.createdAt), desc(schema.comments.id))
            .limit(data.limit + 1),
        )
        const page = rows.slice(0, data.limit)
        const last = page.at(-1)
        return {
          comments: page,
          nextCursor:
            rows.length > data.limit && last
              ? yield* encodeCommentCursor(last.createdAt, last.id)
              : null,
        }
      }),
    ),
  )

export const getDiscussionViewer = createServerFn({ method: "GET" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        postId: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)),
      }),
    ),
  )
  .handler(({ context, data }) =>
    runRequestEffect(
      Effect.gen(function* () {
        const viewer = yield* optionalViewer(context)
        if (!viewer) {
          return { viewerId: null, viewerRole: null, viewerHasHeart: false }
        }
        const database = createD1Database(context.env.DB)
        const post = yield* bindingOperation("getDiscussionViewer.post", () =>
          database
            .select({ id: schema.posts.id })
            .from(schema.posts)
            .where(
              and(
                eq(schema.posts.id, data.postId),
                eq(schema.posts.status, "published"),
                notBannedAccount(schema.posts.authorId),
              ),
            )
            .get(),
        )
        if (!post) return yield* notFoundFailure("The post was not found.")
        const heart = yield* bindingOperation("getDiscussionViewer.heart", () =>
          database
            .select({ postId: schema.reactions.postId })
            .from(schema.reactions)
            .where(
              and(
                eq(schema.reactions.postId, post.id),
                eq(schema.reactions.userId, viewer.user.id),
              ),
            )
            .get(),
        )
        return {
          viewerId: viewer.user.id,
          viewerRole: viewer.user.role ?? null,
          viewerHasHeart: heart !== undefined,
        }
      }),
    ),
  )

export const getFeedHeartStates = createServerFn({ method: "GET" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        postIds: Schema.String.check(Schema.isMinLength(1))
          .check(Schema.isMaxLength(64))
          .pipe(Schema.Array, Schema.mutable)
          .check(Schema.isMinLength(1))
          .check(Schema.isMaxLength(FEED_HEART_BATCH_SIZE)),
      }),
    ),
  )
  .handler(({ context, data }) =>
    runRequestEffect(
      Effect.gen(function* () {
        const viewer = yield* optionalViewer(context)
        if (!viewer) return { heartPostIds: [] }

        const database = createD1Database(context.env.DB)
        const heartPostIds = yield* bindingOperation("getFeedHeartStates.heartPostIds", () =>
          listViewerFeedHeartPostIds(database, viewer.user.id, data.postIds),
        )

        return { heartPostIds }
      }),
    ),
  )

export const setHeart = createServerFn({ method: "POST" })
  .middleware([authenticatedServerFunctionMiddleware])
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        postId: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)),
        active: Schema.Boolean,
      }),
    ),
  )
  .handler(({ context, data }) =>
    runRequestEffect(
      Effect.gen(function* () {
        const { database, session } = context
        const limited = yield* bindingOperation("setHeart.limited", () =>
          context.env.REACTION_RATE_LIMITER.limit({ key: session.user.id }),
        )
        if (!limited.success)
          return yield* rateLimitedFailure(
            "You're adding hearts too fast. Wait a minute and try again.",
          )
        const post = yield* bindingOperation("setHeart.post", () =>
          database
            .select({ id: schema.posts.id })
            .from(schema.posts)
            .where(
              and(
                eq(schema.posts.id, data.postId),
                eq(schema.posts.status, "published"),
                notBannedAccount(schema.posts.authorId),
              ),
            )
            .get(),
        )
        if (!post) return yield* notFoundFailure("The post was not found.")
        return yield* Effect.gen(function* () {
          if (data.active) {
            yield* bindingOperation("setHeart.operation", () =>
              database
                .insert(schema.reactions)
                .values({ postId: post.id, userId: session.user.id })
                .onConflictDoNothing(),
            )
          } else {
            yield* bindingOperation("setHeart.operation", () =>
              database
                .delete(schema.reactions)
                .where(
                  and(
                    eq(schema.reactions.postId, post.id),
                    eq(schema.reactions.userId, session.user.id),
                  ),
                ),
            )
          }
          const heartCount = yield* bindingOperation("setHeart.aggregate", () =>
            countPostHearts(database, post.id),
          )
          return { heartCount }
        }).pipe(Effect.uninterruptible)
      }),
    ),
  )

export const createComment = createServerFn({ method: "POST" })
  .middleware([authenticatedServerFunctionMiddleware])
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        postId: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)),
        content: commentInputSchema,
        parentCommentId: Schema.optional(Schema.String.check(Schema.isUUID())),
      }),
    ),
  )
  .handler(({ context, data }) =>
    runRequestEffect(
      Effect.gen(function* () {
        const { database, session } = context
        const limited = yield* bindingOperation("createComment.limited", () =>
          context.env.COMMENT_RATE_LIMITER.limit({ key: session.user.id }),
        )
        if (!limited.success)
          return yield* rateLimitedFailure(
            "You're commenting too fast. Wait a minute and try again.",
          )
        const post = yield* bindingOperation("createComment.post", () =>
          database
            .select({ id: schema.posts.id, authorId: schema.posts.authorId })
            .from(schema.posts)
            .where(
              and(
                eq(schema.posts.id, data.postId),
                eq(schema.posts.status, "published"),
                notBannedAccount(schema.posts.authorId),
              ),
            )
            .get(),
        )
        if (!post) return yield* notFoundFailure("The post was not found.")
        const parentCommentId = data.parentCommentId
        const parent = parentCommentId
          ? yield* bindingOperation("createComment.operation", () =>
              database
                .select({
                  id: schema.comments.id,
                  postId: schema.comments.postId,
                  authorId: schema.comments.authorId,
                  parentId: schema.comments.parentId,
                })
                .from(schema.comments)
                .where(
                  and(
                    eq(schema.comments.id, parentCommentId),
                    eq(schema.comments.status, "published"),
                    notBannedAccount(schema.comments.authorId),
                  ),
                )
                .get(),
            )
          : null
        if (data.parentCommentId && (!parent || parent.postId !== post.id)) {
          return yield* notFoundFailure("The comment you are replying to was not found.")
        }
        if (parent?.parentId)
          return yield* invalidInputFailure("Replies can only be one level deep.")
        const id = yield* randomUuid
        const jobs: (
          | ReturnType<typeof replyEmailJob>
          | ReturnType<typeof commentEmailJob>
          | PushDeliveryJob
        )[] = []
        if (parent && parent.authorId !== session.user.id) {
          jobs.push(replyEmailJob(parent.authorId, id))
          const subscriptions = yield* bindingOperation("createComment.subscriptions", () =>
            listActivePushSubscriptionIds(database, parent.authorId),
          )
          jobs.push(
            ...subscriptions.map(({ subscriptionId }) =>
              replyPushJob({ recipientUserId: parent.authorId, subscriptionId }, id),
            ),
          )
        }
        if (post.authorId !== session.user.id && (!parent || parent.authorId !== post.authorId)) {
          jobs.push(commentEmailJob(post.authorId, id))
          const subscriptions = yield* bindingOperation("createComment.subscriptions", () =>
            listActivePushSubscriptionIds(database, post.authorId),
          )
          jobs.push(
            ...subscriptions.map(({ subscriptionId }) =>
              commentPushJob({ recipientUserId: post.authorId, subscriptionId }, id),
            ),
          )
        }
        return yield* Effect.gen(function* () {
          yield* bindingOperation("createComment.operation", () =>
            database.batch([
              database.insert(schema.comments).values({
                id,
                postId: post.id,
                authorId: session.user.id,
                parentId: parent?.id,
                content: data.content,
              }),
              ...jobs.map((job) =>
                database
                  .insert(schema.outbox)
                  .values({ id: job.idempotencyKey, kind: job.type, payload: job })
                  .onConflictDoNothing(),
              ),
            ]),
          )
          if (jobs.length > 0) {
            context.executionContext.waitUntil(
              context.env.JOBS.sendBatch(jobs.map((job) => ({ body: job }))),
            )
          }
          const createdAt = yield* DateTime.nowAsDate
          return { id, content: data.content, parentId: parent?.id ?? null, createdAt }
        }).pipe(Effect.uninterruptible)
      }),
    ),
  )

export const deleteComment = createServerFn({ method: "POST" })
  .middleware([authenticatedServerFunctionMiddleware])
  .validator(serverFunctionValidator(Schema.Struct({ id: Schema.String.check(Schema.isUUID()) })))
  .handler(({ context, data }) =>
    runRequestEffect(
      Effect.gen(function* () {
        const { database, session } = context
        const limited = yield* bindingOperation("deleteComment.limited", () =>
          context.env.USER_RATE_LIMITER.limit({ key: `delete-comment:${session.user.id}` }),
        )
        if (!limited.success)
          return yield* rateLimitedFailure(
            "You're deleting comments too fast. Wait a minute and try again.",
          )
        const comment = yield* bindingOperation("deleteComment.comment", () =>
          database
            .select({
              id: schema.comments.id,
              authorId: schema.comments.authorId,
              status: schema.comments.status,
            })
            .from(schema.comments)
            .where(eq(schema.comments.id, data.id))
            .get(),
        )
        if (!comment || comment.status === "deleted")
          return yield* notFoundFailure("The comment was not found.")
        if (comment.authorId !== session.user.id && session.user.role !== "admin") {
          return yield* forbiddenFailure("You cannot delete this comment.")
        }
        const deletedAt = yield* DateTime.nowAsDate
        const deleteRow = database
          .update(schema.comments)
          .set({ status: "deleted", deletedAt, content: "[deleted]" })
          .where(eq(schema.comments.id, comment.id))
        return yield* Effect.gen(function* () {
          if (comment.authorId === session.user.id) {
            yield* bindingOperation("deleteComment.operation", () => deleteRow)
          } else {
            const auditId = yield* randomUuid
            yield* bindingOperation("deleteComment.operation", () =>
              database.batch([
                deleteRow,
                database.insert(schema.auditEvents).values({
                  id: auditId,
                  actorId: session.user.id,
                  action: "comment.delete",
                  entityType: "comment",
                  entityId: comment.id,
                  metadata: { authorId: comment.authorId },
                }),
              ]),
            )
          }
          return { id: comment.id }
        }).pipe(Effect.uninterruptible)
      }),
    ),
  )
