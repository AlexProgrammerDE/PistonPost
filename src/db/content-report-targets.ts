import { and, eq } from "drizzle-orm"
import { Effect } from "effect"

import { notBannedAccount } from "./account-ban"
import type { D1DatabaseClient } from "./d1-database"
import { query } from "./database-service"
import { comments, posts, profiles } from "./schema"

export type ContentReportTarget =
  | { readonly type: "post"; readonly id: string }
  | { readonly type: "comment"; readonly id: string }
  | { readonly type: "profile"; readonly normalizedUsername: string }

function reportTargetOwnerQuery(database: D1DatabaseClient, target: ContentReportTarget) {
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
  target: ContentReportTarget,
) {
  const row = yield* query("content-report.target-owner", (database) =>
    reportTargetOwnerQuery(database, target),
  )
  const owner: { readonly ownerId: string } | null = row ?? null
  return owner
})
