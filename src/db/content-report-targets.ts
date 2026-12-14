import { and, eq } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

import { notBannedAccount } from "./account-ban"
import { databaseOperation } from "./database-service"
import type * as databaseSchema from "./schema"
import { comments, posts, profiles } from "./schema"

type Database = BaseSQLiteDatabase<"sync" | "async", unknown, typeof databaseSchema>

export type ContentReportTarget =
  | { readonly type: "post"; readonly id: string }
  | { readonly type: "comment"; readonly id: string }
  | { readonly type: "profile"; readonly normalizedUsername: string }

function reportTargetOwnerQuery(database: Database, target: ContentReportTarget) {
  if (target.type === "post") {
    return database
      .select({ ownerId: posts.authorId })
      .from(posts)
      .where(
        and(
          eq(posts.id, target.id),
          eq(posts.status, "published"),
          notBannedAccount(posts.authorId),
        ),
      )
      .get()
  }
  if (target.type === "comment") {
    return database
      .select({ ownerId: comments.authorId })
      .from(comments)
      .innerJoin(posts, eq(posts.id, comments.postId))
      .where(
        and(
          eq(comments.id, target.id),
          eq(comments.status, "published"),
          notBannedAccount(comments.authorId),
          eq(posts.status, "published"),
          notBannedAccount(posts.authorId),
        ),
      )
      .get()
  }
  return database
    .select({ ownerId: profiles.userId })
    .from(profiles)
    .where(
      and(
        eq(profiles.normalizedUsername, target.normalizedUsername),
        notBannedAccount(profiles.userId),
      ),
    )
    .get()
}

/**
 * Find the owner of content that a viewer can report. Only content that public reads show is
 * reportable, so hidden content, including everything from a banned account, is not found.
 */
export const findReportTargetOwner = Effect.fn("ContentReport.targetOwner")(function* (
  database: Database,
  target: ContentReportTarget,
) {
  const row = yield* databaseOperation("content-report.target-owner", () =>
    reportTargetOwnerQuery(database, target),
  )
  const owner: { readonly ownerId: string } | null = row ?? null
  return owner
})
