import { afterEach, describe, expect } from "bun:test"

import { Effect } from "effect"

import { createUser } from "@/db/factories"
import { emailPreferenceChanges, user, userSettings } from "@/db/schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "@/db/test-database"
import { signUnsubscribeToken } from "@/email/unsubscribe"
import { effectTest } from "@/tests/effect-test"

import { parseOneClickUnsubscribeRequest } from "./email-one-click"
import { applyUnsubscribeToken } from "./email-preference-service"

const secret = "test-only-unsubscribe-secret-at-least-32-characters"
const rotatedSecret = "test-only-current-unsubscribe-secret-at-least-32-characters"
let close: (() => void) | undefined

afterEach(() => {
  close?.()
  close = undefined
})

describe("email unsubscribe preferences", () => {
  effectTest(
    "accepts a retained signing key, disables only its category, and records the change",
    () =>
      Effect.gen(function* () {
        const database = createMigratedTestDatabase()
        close = () => {
          database.$client.close()
        }
        database.insert(user).values(createUser()).run()
        database.insert(userSettings).values({ userId: "test-user" }).run()
        const token = yield* signUnsubscribeToken("test-user", "comment-email", secret)

        const preference = yield* applyUnsubscribeToken(
          token,
          [rotatedSecret, secret],
          "one-click",
        ).pipe(Effect.provide(testDatabaseLayer(database)))

        expect(preference).toBe("comment-email")
        expect(database.select().from(userSettings).get()).toMatchObject({
          commentNotifications: false,
          replyNotifications: true,
          productNotifications: false,
        })
        expect(database.select().from(emailPreferenceChanges).get()).toMatchObject({
          userId: "test-user",
          preference: "comment-email",
          enabled: false,
          source: "one-click",
        })
      }),
  )

  effectTest("treats an unsubscribe for a deleted account as complete", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      const token = yield* signUnsubscribeToken("deleted-user", "reply-email", secret)

      const result = yield* applyUnsubscribeToken(token, [secret], "one-click").pipe(
        Effect.provide(testDatabaseLayer(database)),
      )

      expect(result).toBe("reply-email")
      expect(database.select().from(emailPreferenceChanges).all()).toHaveLength(0)
    }),
  )
})

function parse(contentType: string, body: string) {
  return parseOneClickUnsubscribeRequest(
    new Request("https://post.pistonmaster.net/email/unsubscribe?token=signed", {
      method: "POST",
      headers: { "Content-Type": contentType },
      body,
    }),
  )
}

describe("one-click unsubscribe request", () => {
  effectTest("accepts only the RFC 8058 form field and the exact signed URL", () =>
    Effect.gen(function* () {
      const oneClick = yield* parse(
        "application/x-www-form-urlencoded",
        "List-Unsubscribe=One-Click",
      )
      expect(oneClick).toEqual({
        kind: "valid",
        token: "signed",
      })
      const extraField = yield* parse(
        "application/x-www-form-urlencoded",
        "List-Unsubscribe=One-Click&return=/settings",
      )
      expect(extraField).toEqual({ kind: "invalid", status: 400 })
      const multipart = yield* parse("multipart/form-data; boundary=missing", "not multipart")
      expect(multipart).toEqual({
        kind: "invalid",
        status: 400,
      })
    }),
  )
})
