import { and, eq, gt, isNull, or } from "drizzle-orm"
import { DateTime, Effect } from "effect"

import * as schema from "@/db/schema"

import { query } from "./database-service"

export const listActivePushSubscriptionIds = Effect.fn("PushSubscriptions.activeIds")(function* (
  recipientUserId: string,
) {
  const now = yield* DateTime.nowAsDate
  return yield* query("push-subscriptions.active-ids", (database) =>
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
