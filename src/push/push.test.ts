import { describe, expect, it } from "bun:test"

import { Effect, Result } from "effect"
import { WebPushError } from "web-push"

import { commentPushJob, decodePushDeliveryJob, replyPushJob } from "@/push/jobs"
import { hashPushEndpoint, isTrustedPushEndpoint } from "@/push/subscription"
import { classifyPushFailure } from "@/push/transport"
import { effectTest } from "@/tests/effect-test"

function providerFailure(statusCode: number, headers: Record<string, string> = {}) {
  return new WebPushError("provider response", statusCode, headers, "", "redacted")
}

describe("push delivery contracts", () => {
  it("creates independently idempotent jobs for each subscription", () => {
    const first = commentPushJob(
      { recipientUserId: "recipient", subscriptionId: "subscription-one" },
      "comment",
    )
    const second = commentPushJob(
      { recipientUserId: "recipient", subscriptionId: "subscription-two" },
      "comment",
    )

    expect(first.idempotencyKey).not.toBe(second.idempotencyKey)
    expect(Result.isSuccess(decodePushDeliveryJob(first))).toBe(true)
    const reply = replyPushJob(
      { recipientUserId: "recipient", subscriptionId: "subscription-one" },
      "comment",
    )
    const decoded = decodePushDeliveryJob({
      version: reply.version,
      type: reply.type,
      idempotencyKey: reply.idempotencyKey,
      recipientUserId: reply.recipientUserId,
      subscriptionId: reply.subscriptionId,
      commentId: reply.commentId,
      endpoint: "https://fcm.googleapis.com/a-capability",
    })
    expect(Result.isSuccess(decoded)).toBe(true)
    if (Result.isSuccess(decoded)) {
      expect("endpoint" in decoded.success).toBe(false)
    }
  })

  it("accepts known browser push services and rejects arbitrary destinations", () => {
    expect(isTrustedPushEndpoint("https://fcm.googleapis.com/fcm/send/example")).toBe(true)
    expect(
      isTrustedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/example"),
    ).toBe(true)
    expect(isTrustedPushEndpoint("https://web.push.apple.com/QP/example")).toBe(true)
    expect(isTrustedPushEndpoint("https://wns2-am3p.notify.windows.com/w/?token=example")).toBe(
      true,
    )
    expect(isTrustedPushEndpoint("https://example.com/push")).toBe(false)
    expect(isTrustedPushEndpoint("http://fcm.googleapis.com/push")).toBe(false)
    expect(isTrustedPushEndpoint("https://fcm.googleapis.com:8443/push")).toBe(false)
  })

  effectTest("hashes endpoint capabilities without preserving the endpoint", () =>
    Effect.gen(function* () {
      const [first, second] = yield* Effect.all(
        [
          hashPushEndpoint("https://fcm.googleapis.com/fcm/send/first"),
          hashPushEndpoint("https://fcm.googleapis.com/fcm/send/second"),
        ],
        { concurrency: "unbounded" },
      )

      expect(first).toHaveLength(64)
      expect(first).not.toBe(second)
      expect(first).toMatch(/^[a-f0-9]{64}$/u)
    }),
  )

  it("separates expired, rate-limited, terminal, and retryable provider failures", () => {
    expect(classifyPushFailure(providerFailure(410), 0)._tag).toBe("PushSubscriptionExpired")
    expect(classifyPushFailure(providerFailure(429, { "retry-after": "120" }), 0)).toMatchObject({
      _tag: "PushRateLimited",
      retryAfterSeconds: 120,
    })
    expect(classifyPushFailure(providerFailure(403), 0)).toMatchObject({
      _tag: "PushDeliveryError",
      retryable: false,
    })
    expect(classifyPushFailure(providerFailure(503), 0)).toMatchObject({
      _tag: "PushDeliveryError",
      retryable: true,
    })
    const now = Date.UTC(2026, 0, 1)
    expect(
      classifyPushFailure(
        providerFailure(429, { "retry-after": "Thu, 01 Jan 2026 00:02:00 GMT" }),
        now,
      ),
    ).toMatchObject({ _tag: "PushRateLimited", retryAfterSeconds: 120 })
  })
})
