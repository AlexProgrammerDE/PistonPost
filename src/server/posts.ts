import { createServerFn } from "@tanstack/react-start"
import { getRequestHeaders } from "@tanstack/react-start/server"
import { DateTime, Effect, Schema } from "effect"

import { databaseClient } from "@/db/database-service"
import { incrementPostViewCount } from "@/db/post-view-repository"
import {
  getPublishedPostRead,
  getPublishedPostTrackingContext,
  getPublicProfileRead,
  getPublicTagRead,
  listPublicPostReads,
} from "@/db/public-read-model"
import { decodePublicPostCursor, encodePublicPostCursor } from "@/domain/cursor"
import { POST_VIEW_SURFACES } from "@/domain/post-view"
import { serverFunctionValidator } from "@/lib/server-function-error"
import { effectHandler } from "@/server/request-effect"
import { findRequestSession, requestActor } from "@/server/request-session"

import { findModeratedPostTombstone } from "./post-tombstone"
import { recordPostView } from "./post-view-tracking"

const feedInput = Schema.Struct({
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  limit: Schema.Finite.check(Schema.isInt())
    .check(Schema.isGreaterThanOrEqualTo(1))
    .check(Schema.isLessThanOrEqualTo(30))
    .pipe(Schema.withDecodingDefaultType(Effect.succeed(12))),
  tag: Schema.optional(Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64))),
  username: Schema.optional(Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(32))),
})

const postViewInput = Schema.Struct({
  postIds: Schema.Trim.check(Schema.isMinLength(1))
    .check(Schema.isMaxLength(64))
    .pipe(Schema.Array, Schema.mutable)
    .check(Schema.isMinLength(1))
    .check(Schema.isMaxLength(30)),
  surface: Schema.Literals(POST_VIEW_SURFACES),
})

export const getPublicFeed = createServerFn({ method: "GET" })
  .validator(serverFunctionValidator(feedInput))
  .handler(
    effectHandler(({ data }) =>
      Effect.gen(function* () {
        const cursor = data.cursor ? yield* decodePublicPostCursor(data.cursor) : null
        const database = yield* databaseClient
        const page = yield* listPublicPostReads(database, {
          cursor,
          limit: data.limit,
          tag: data.tag?.toLocaleLowerCase("en-US"),
          username: data.username?.toLocaleLowerCase("en-US"),
        })

        return {
          posts: page.posts,
          nextCursor: page.nextCursor ? encodePublicPostCursor(page.nextCursor) : null,
        }
      }),
    ),
  )

export const getPublishedPost = createServerFn({ method: "GET" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({ id: Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)) }),
    ),
  )
  .handler(
    effectHandler(({ data }) =>
      Effect.flatMap(databaseClient, (database) => getPublishedPostRead(database, data.id)),
    ),
  )

/**
 * The tombstone of a moderated post for its owner or an active administrator. Everyone else gets
 * null, the same answer as a missing post. The response is private because it depends on the
 * session. Server function responses never use the public cache.
 */
export const getModeratedPost = createServerFn({ method: "GET" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({ id: Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)) }),
    ),
  )
  .handler(
    effectHandler(({ context, data }) =>
      Effect.gen(function* () {
        const session = yield* findRequestSession(context)
        const now = yield* DateTime.nowAsDate
        const database = yield* databaseClient
        return yield* findModeratedPostTombstone(
          database,
          requestActor(session?.user, now),
          data.id,
          now,
        )
      }),
    ),
  )

export const trackPostViews = createServerFn({ method: "POST" })
  .validator(serverFunctionValidator(postViewInput))
  .handler(
    effectHandler(({ context, data }) =>
      Effect.gen(function* () {
        const headers = getRequestHeaders()
        const database = yield* databaseClient
        const address = headers.get("cf-connecting-ip") ?? "local"
        const dependencies = {
          analytics: context.env.ANALYTICS,
          findPublishedPost: (postId: string) => getPublishedPostTrackingContext(database, postId),
          incrementViewCount: (postId: string) => incrementPostViewCount(database, postId),
          limiter: context.env.POST_VIEW_RATE_LIMITER,
        }
        const postIds = Array.from(new Set(data.postIds))
        const results = yield* Effect.forEach(
          postIds,
          (postId) =>
            recordPostView(dependencies, {
              address,
              postId,
              surface: data.surface,
            }).pipe(Effect.map((viewCount) => ({ postId, viewCount }))),
          { concurrency: 4 },
        )

        return {
          views: results.flatMap(({ postId, viewCount }) =>
            viewCount === null ? [] : [{ postId, viewCount }],
          ),
        }
      }),
    ),
  )

export const getPublicProfile = createServerFn({ method: "GET" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        username: Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(32)),
      }),
    ),
  )
  .handler(
    effectHandler(({ data }) =>
      Effect.flatMap(databaseClient, (database) => getPublicProfileRead(database, data.username)),
    ),
  )

export const getPublicTag = createServerFn({ method: "GET" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        tag: Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64)),
      }),
    ),
  )
  .handler(
    effectHandler(({ data }) =>
      Effect.flatMap(databaseClient, (database) =>
        getPublicTagRead(database, data.tag.toLocaleLowerCase("en-US")),
      ),
    ),
  )
