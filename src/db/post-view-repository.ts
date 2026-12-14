import { sql } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { Effect } from "effect"

import { databaseOperation } from "./database-service"
import type * as databaseSchema from "./schema"
import { postViewCounts } from "./schema"

type Database = BaseSQLiteDatabase<"sync" | "async", unknown, typeof databaseSchema>

export const incrementPostViewCount = Effect.fn("PostView.increment")(function* (
  database: Database,
  postId: string,
) {
  const rows = yield* databaseOperation("post-view.increment", () =>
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
