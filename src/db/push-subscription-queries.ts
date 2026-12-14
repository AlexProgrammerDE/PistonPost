import { and, eq, gt, isNull, or } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { DateTime, Effect } from "effect"

import * as schema from "@/db/schema"

import { databaseOperation } from "./database-service"

type ReadDatabase = BaseSQLiteDatabase<"sync" | "async", unknown, typeof schema>

export const listActivePushSubscriptionIds = Effect.fn("PushSubscriptions.activeIds")(function* (
  database: ReadDatabase,
  recipientUserId: string,
) {
  const now = yield* DateTime.nowAsDate
  return yield* databaseOperation("push-subscriptions.active-ids", () =>
    database
      .select({ subscriptionId: schema.pushSubscriptions.id })
      .from(schema.pushSubscriptions)
      .innerJoin(schema.session, eq(schema.session.id, schema.pushSubscriptions.sessionId))
      .where(
        and(
          eq(schema.pushSubscriptions.userId, recipientUserId),
          isNull(schema.pushSubscriptions.disabledAt),
          gt(schema.session.expiresAt, now),
          or(
            isNull(schema.pushSubscriptions.expirationTime),
            gt(schema.pushSubscriptions.expirationTime, now),
          ),
        ),
      ),
  )
})
