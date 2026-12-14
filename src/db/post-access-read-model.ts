import { and, desc, eq } from "drizzle-orm"
import { Effect } from "effect"

import { bannedAccount } from "./account-ban"
import { query } from "./database-service"
import { auditEvents, posts, profiles, user } from "./schema"

/**
 * The fields a post access decision needs, plus what a tombstone shows. This read applies no
 * visibility rule. The caller must pass the record through `postDetailAccess` before showing it.
 */
export const getPostAccessRecord = Effect.fn("PostAccess.record")(function* (
  id: string,
  now: Date,
) {
  const record = yield* query("post-access.record", (database) =>
    database
      .select({
        id: posts.id,
        authorId: posts.authorId,
        status: posts.status,
        type: posts.type,
        title: posts.title,
        moderationReason: posts.moderationReason,
        authorBanned: bannedAccount(posts.authorId, now),
        authorName: user.name,
        authorUsername: profiles.username,
        authorNormalizedUsername: profiles.normalizedUsername,
      })
      .from(posts)
      .innerJoin(user, eq(user.id, posts.authorId))
      .innerJoin(profiles, eq(profiles.userId, posts.authorId))
      .where(eq(posts.id, id))
      .get(),
  )
  return record ?? null
})

/**
 * When an administrator last hid the post, from the audit log. The post's own update time is not
 * used because the owner can still edit a hidden post.
 */
export const getPostHiddenAt = Effect.fn("PostAccess.hiddenAt")(function* (postId: string) {
  const event = yield* query("post-access.hidden-at", (database) =>
    database
      .select({ createdAt: auditEvents.createdAt })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.entityType, "post"),
          eq(auditEvents.entityId, postId),
          eq(auditEvents.action, "post.hide"),
        ),
      )
      .orderBy(desc(auditEvents.createdAt))
      .limit(1)
      .get(),
  )
  return event?.createdAt ?? null
})
