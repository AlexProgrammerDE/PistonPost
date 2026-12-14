import { and, eq } from "drizzle-orm"
import { Effect } from "effect"

import { RepositoryError } from "@/domain/errors"

import { notBannedAccount } from "./account-ban"
import { query } from "./database-service"
import * as schema from "./schema"

function repositoryError(operation: string, cause: unknown) {
  return RepositoryError.make({
    operation,
    message: cause instanceof Error ? cause.message : "The database operation failed.",
  })
}

/** Follow reads and writes on the current `Database` session. */
export const followRepository = {
  findUserFollow: Effect.fn("FollowRepository.findUserFollow")(function* (
    viewerId: string,
    normalizedUsername: string,
  ) {
    const row = yield* query("follow.findUser", (database) =>
      database
        .select({
          targetId: schema.profiles.userId,
          followedId: schema.userFollows.followedUserId,
        })
        .from(schema.profiles)
        .leftJoin(
          schema.userFollows,
          and(
            eq(schema.userFollows.followedUserId, schema.profiles.userId),
            eq(schema.userFollows.followerId, viewerId),
          ),
        )
        // A banned account's profile is hidden, so it cannot be followed either.
        .where(
          and(
            eq(schema.profiles.normalizedUsername, normalizedUsername),
            notBannedAccount(schema.profiles.userId),
          ),
        )
        .get(),
    ).pipe(Effect.mapError((error) => repositoryError(error.operation, error.cause)))
    return row ? { targetId: row.targetId, following: row.followedId !== null } : null
  }),
  findTagFollow: Effect.fn("FollowRepository.findTagFollow")(function* (
    viewerId: string,
    normalizedTag: string,
  ) {
    const row = yield* query("follow.findTag", (database) =>
      database
        .select({ targetId: schema.tags.id, followedId: schema.tagFollows.tagId })
        .from(schema.tags)
        .leftJoin(
          schema.tagFollows,
          and(eq(schema.tagFollows.tagId, schema.tags.id), eq(schema.tagFollows.userId, viewerId)),
        )
        .where(eq(schema.tags.normalizedName, normalizedTag))
        .get(),
    ).pipe(Effect.mapError((error) => repositoryError(error.operation, error.cause)))
    return row ? { targetId: row.targetId, following: row.followedId !== null } : null
  }),
  setUserFollow: Effect.fn("FollowRepository.setUserFollow")(function* (
    viewerId: string,
    targetUserId: string,
    following: boolean,
  ) {
    yield* query("follow.setUser", (database) =>
      following
        ? database
            .insert(schema.userFollows)
            .values({ followerId: viewerId, followedUserId: targetUserId })
            .onConflictDoNothing()
        : database
            .delete(schema.userFollows)
            .where(
              and(
                eq(schema.userFollows.followerId, viewerId),
                eq(schema.userFollows.followedUserId, targetUserId),
              ),
            ),
    ).pipe(Effect.mapError((error) => repositoryError(error.operation, error.cause)))
  }),
  setTagFollow: Effect.fn("FollowRepository.setTagFollow")(function* (
    viewerId: string,
    tagId: string,
    following: boolean,
  ) {
    yield* query("follow.setTag", (database) =>
      following
        ? database
            .insert(schema.tagFollows)
            .values({ userId: viewerId, tagId })
            .onConflictDoNothing()
        : database
            .delete(schema.tagFollows)
            .where(and(eq(schema.tagFollows.userId, viewerId), eq(schema.tagFollows.tagId, tagId))),
    ).pipe(Effect.mapError((error) => repositoryError(error.operation, error.cause)))
  }),
}
