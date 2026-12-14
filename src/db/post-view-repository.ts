import { sql } from "drizzle-orm"
import { Effect } from "effect"

import { query } from "./database-service"
import { postViewCounts } from "./schema"

export const incrementPostViewCount = Effect.fn("PostView.increment")(function* (postId: string) {
  const rows = yield* query("post-view.increment", (database) =>
    database
      .insert(postViewCounts)
      .values({ postId, viewCount: 1 })
      .onConflictDoUpdate({
        target: postViewCounts.postId,
        set: { viewCount: sql`${postViewCounts.viewCount} + 1` },
      })
      .returning({ viewCount: postViewCounts.viewCount }),
  )

  return rows[0]?.viewCount ?? null
})
