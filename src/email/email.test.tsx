import { describe, expect, it } from "bun:test"

import { Clock, Effect, Result, Exit, Layer } from "effect"

import { effectTest } from "@/tests/effect-test"
import { jsonText } from "@/tests/json-text"
import { failedRequest } from "@/tests/run-test-effect"

import { decodeEmailDeliveryJob, securityEmailJob } from "./jobs"
import {
  authenticationMessage,
  productUpdateMessage,
  securityNotificationMessage,
} from "./messages"
import { renderEmail } from "./render-email"
import {
  createCloudflareEmailTransport,
  createCaptureEmailTransport,
  deliverEmail,
  deliverImmediateEmail,
  EmailDeliveryError,
  EmailRenderer,
  EmailTransport,
} from "./transport"
import { signUnsubscribeToken, UnsubscribeTokenError, verifyUnsubscribeToken } from "./unsubscribe"

/** Returns whether the Cloudflare transport marks a provider error code as retryable. */
const providerErrorIsRetryable = Effect.fn("providerErrorIsRetryable")(function* (code: string) {
  const transport = createCloudflareEmailTransport({
    send: () => failedRequest(Object.assign(new Error("Provider error"), { code })),
  })
  const result = yield* transport
    .send({
      subject: "Subject",
      html: "<p>Body</p>",
      text: "Body",
      to: "recipient@example.com",
      from: "auth@example.com",
      idempotencyKey: `provider:${code}`,
    })
    .pipe(Effect.result)
  return Result.isFailure(result) ? result.failure.retryable : undefined
})

describe("transactional email", () => {
  effectTest("renders branded HTML and a plain-text fallback", () =>
    Effect.gen(function* () {
      const rendered = yield* renderEmail(
        authenticationMessage({
          template: "password-reset",
          email: "recipient@example.com",
          url: "https://post.pistonmaster.net/auth/reset-password?token=redacted",
          expirationMinutes: 60,
        }),
      )

      expect(rendered.subject).toBe("Reset your PistonPost password")
      expect(rendered.html).toContain(
        "https://post.pistonmaster.net/auth/reset-password?token=redacted",
      )
      expect(rendered.text).toContain("RESET YOUR PASSWORD")
      expect(rendered.text).toContain("in 60 minutes")
    }),
  )

  effectTest("captures local messages without external delivery", () =>
    Effect.gen(function* () {
      const captured: Parameters<ReturnType<typeof createCaptureEmailTransport>["send"]>[0][] = []
      const transport = createCaptureEmailTransport(captured)
      const rendered = yield* renderEmail(
        authenticationMessage({
          template: "email-otp",
          purpose: "email-verification",
          email: "recipient@example.com",
          code: "123456",
          expirationMinutes: 5,
        }),
      )

      yield* transport.send({
        ...rendered,
        to: "recipient@example.com",
        from: "auth@example.com",
        idempotencyKey: "verification:test",
      })

      expect(captured).toHaveLength(1)
      expect(captured[0]?.text).toContain("123456")
    }),
  )

  effectTest("renders account approval and security mail with the Better Auth UI templates", () =>
    Effect.gen(function* () {
      const securityUrl = "https://post.pistonmaster.net/settings/security"
      const [accountDeletion, newDevice] = yield* Effect.all(
        [
          renderEmail(
            authenticationMessage({
              template: "account-deletion",
              email: "delete@example.com",
              url: "https://post.pistonmaster.net/auth/redirect?redirectTo=redacted",
              expirationHours: 24,
            }),
          ),
          renderEmail(
            securityNotificationMessage({
              template: "new-device",
              email: "recipient@example.com",
              secureAccountUrl: securityUrl,
              timestamp: "2026-07-26T12:00:00.000Z",
            }),
          ),
        ],
        { concurrency: "unbounded" },
      )

      expect(accountDeletion.text).toContain("24 hours")
      expect(newDevice.html).toContain(securityUrl)
      expect(newDevice.text).not.toContain("IP Address")
    }),
  )

  effectTest("sends immediate authentication email once without automatic retries", () =>
    Effect.gen(function* () {
      let attempts = 0
      const transportLayer = Layer.succeed(EmailTransport, {
        send: () =>
          Effect.suspend(() => {
            attempts += 1
            return attempts < 3
              ? Effect.fail(
                  EmailDeliveryError.make({
                    message: "Temporary failure",
                    code: "E_INTERNAL_SERVER_ERROR",
                    retryable: true,
                  }),
                )
              : Effect.void
          }),
      })

      const failure = yield* deliverImmediateEmail({
        content: authenticationMessage({
          template: "password-reset",
          email: "recipient@example.com",
          url: "https://post.pistonmaster.net/reset",
          expirationMinutes: 60,
        }),
        to: "recipient@example.com",
        from: "auth@example.com",
        idempotencyKey: "password-reset:test",
      }).pipe(Effect.flip, Effect.provide([EmailRenderer.layer, transportLayer]))

      expect(failure).toMatchObject({
        _tag: "EmailDeliveryError",
        code: "E_INTERNAL_SERVER_ERROR",
      })
      expect(attempts).toBe(1)
    }),
  )

  it("decodes ID-only durable notification jobs", () => {
    const result = decodeEmailDeliveryJob({
      version: 2,
      type: "email.comment",
      idempotencyKey: "email.comment:user-one:comment-one",
      recipientUserId: "user-one",
      commentId: "comment-one",
    })

    expect(Result.isSuccess(result)).toBeTrue()
    expect(jsonText(result)).not.toContain("@example.com")
  })

  it("rejects legacy, recipient-bearing, and pre-rendered queue payloads", () => {
    const result = decodeEmailDeliveryJob({
      version: 1,
      type: "email.comment",
      idempotencyKey: "unsafe",
      to: "author@example.com",
      html: "<script>not allowed</script>",
    })

    expect(Result.isFailure(result)).toBeTrue()
  })

  effectTest("renders a working product unsubscribe link", () =>
    Effect.gen(function* () {
      const secret = "test-only-unsubscribe-secret-at-least-32-characters"
      const now = yield* Clock.currentTimeMillis
      const token = yield* signUnsubscribeToken("user-one", "product-email", secret, now + 60_000)
      const claims = yield* verifyUnsubscribeToken(token, secret)
      const rendered = yield* renderEmail(
        productUpdateMessage({
          subject: "A small PistonPost update",
          preview: "New posting controls are ready.",
          heading: "Posting got a little easier",
          message: "You can now keep a draft while media finishes processing.",
          unsubscribeUrl: `https://post.pistonmaster.net/email/unsubscribe?token=${token}`,
        }),
      )

      expect(claims.userId).toBe("user-one")
      expect(claims.preference).toBe("product-email")
      expect(rendered.text).toContain("email/unsubscribe?token=")
    }),
  )

  effectTest("matches the support footer to why the email was sent", () =>
    Effect.gen(function* () {
      const comment = yield* renderEmail({
        template: "comment-notification",
        subject: "Ann commented on Cats",
        preview: "A new comment was posted on Cats.",
        heading: "New comment on your post",
        message: "Ann left a comment on Cats.",
      })
      const emailChange = yield* renderEmail(
        securityNotificationMessage({
          template: "email-changed",
          audience: "previous-email",
          secureAccountUrl: "https://post.pistonmaster.net/settings/security",
        }),
      )

      for (const rendered of [comment, emailChange]) {
        expect(rendered.text).not.toContain("you can ignore it")
      }
      expect(comment.text).toContain("Questions? Contact PistonPost support")
      expect(emailChange.text).toContain("If you did not ask for this change, contact PistonPost")
    }),
  )

  effectTest("supports dark mode in notification email", () =>
    Effect.gen(function* () {
      const rendered = yield* renderEmail({
        template: "reply-notification",
        subject: "Ann replied to your comment",
        preview: "A new reply was posted on Cats.",
        heading: "New reply to your comment",
        message: "Ann replied to your comment on Cats.",
      })

      expect(rendered.html).toContain('name="color-scheme"')
      expect(rendered.html).toContain("prefers-color-scheme: dark")
      expect(rendered.text).not.toContain("prefers-color-scheme")
    }),
  )

  effectTest("adds a List-Unsubscribe header to product delivery", () =>
    Effect.gen(function* () {
      const captured: Parameters<ReturnType<typeof createCaptureEmailTransport>["send"]>[0][] = []
      const unsubscribeUrl = "https://post.pistonmaster.net/email/unsubscribe?token=signed"
      yield* deliverEmail({
        content: productUpdateMessage({
          subject: "A small update",
          preview: "A useful preview",
          heading: "Something changed",
          message: "Here is what changed.",
          unsubscribeUrl,
        }),
        to: "recipient@example.com",
        from: "notifications@example.com",
        idempotencyKey: "product:test",
      }).pipe(
        Effect.provide([
          EmailRenderer.layer,
          Layer.succeed(EmailTransport, createCaptureEmailTransport(captured)),
        ]),
      )

      expect(captured[0]?.headers).toEqual({
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        "List-ID": "PistonPost updates <product-updates.post.pistonmaster.net>",
      })
    }),
  )

  effectTest("does not add unsubscribe headers to required authentication email", () =>
    Effect.gen(function* () {
      const captured: Parameters<ReturnType<typeof createCaptureEmailTransport>["send"]>[0][] = []
      yield* deliverEmail({
        content: authenticationMessage({
          template: "password-reset",
          email: "recipient@example.com",
          url: "https://post.pistonmaster.net/auth/reset-password?token=redacted",
          expirationMinutes: 60,
        }),
        to: "recipient@example.com",
        from: "auth@example.com",
        idempotencyKey: "authentication:test",
      }).pipe(
        Effect.provide([
          EmailRenderer.layer,
          Layer.succeed(EmailTransport, createCaptureEmailTransport(captured)),
        ]),
      )

      expect(captured[0]?.headers).toBeUndefined()
    }),
  )

  effectTest("treats provider-suppressed recipients as a terminal delivery result", () =>
    Effect.gen(function* () {
      const providerError = Object.assign(new Error("Recipient suppressed"), {
        code: "E_RECIPIENT_SUPPRESSED",
      })
      const transport = createCloudflareEmailTransport({
        send: () => failedRequest(providerError),
      })
      const rendered = yield* renderEmail(
        authenticationMessage({
          template: "email-otp",
          purpose: "email-verification",
          email: "recipient@example.com",
          code: "123456",
          expirationMinutes: 5,
        }),
      )

      const result = yield* transport
        .send({
          ...rendered,
          to: "recipient@example.com",
          from: "auth@example.com",
          idempotencyKey: "suppressed:test",
        })
        .pipe(Effect.result)

      expect(Result.isFailure(result)).toBeTrue()
      if (Result.isFailure(result)) {
        expect(result.failure).toMatchObject({
          code: "E_RECIPIENT_SUPPRESSED",
          retryable: false,
        })
      }
    }),
  )

  effectTest(
    "treats payload and recipient rejections as final and other provider errors as retryable",
    () =>
      Effect.gen(function* () {
        for (const code of [
          "E_VALIDATION_ERROR",
          "E_FIELD_MISSING",
          "E_RECIPIENT_NOT_ALLOWED",
          "E_RECIPIENT_SUPPRESSED",
          "E_CONTENT_TOO_LARGE",
          "E_HEADER_VALUE_INVALID",
          "E_HEADERS_TOO_MANY",
        ]) {
          const retryable = yield* providerErrorIsRetryable(code)
          expect({ code, retryable }).toEqual({
            code,
            retryable: false,
          })
        }
        for (const code of [
          "E_RATE_LIMIT_EXCEEDED",
          "E_DAILY_LIMIT_EXCEEDED",
          "E_INTERNAL_SERVER_ERROR",
          "E_DELIVERY_FAILED",
          "E_SENDER_NOT_VERIFIED",
          "E_ACCOUNT_SUSPENDED",
          "E_UNKNOWN",
        ]) {
          const retryable = yield* providerErrorIsRetryable(code)
          expect({ code, retryable }).toEqual({
            code,
            retryable: true,
          })
        }
      }),
  )

  effectTest("puts subjects built from titles and names on one line", () =>
    Effect.gen(function* () {
      const rendered = yield* renderEmail({
        template: "comment-notification",
        subject: "Ann\r\nBcc: someone@example.com commented on Cats\n\u2028and dogs\t",
        preview: "A new comment was posted.",
        heading: "New comment on your post",
        message: "Ann left a comment.",
      })

      expect(rendered.subject).toBe("Ann Bcc: someone@example.com commented on Cats and dogs")
    }),
  )

  effectTest("words the email change notice for the previous and the new address", () =>
    Effect.gen(function* () {
      const secureAccountUrl = "https://post.pistonmaster.net/settings/security"
      const [previous, current] = yield* Effect.all(
        [
          renderEmail(
            securityNotificationMessage({
              template: "email-changed",
              audience: "previous-email",
              secureAccountUrl,
            }),
          ),
          renderEmail(
            securityNotificationMessage({
              template: "email-changed",
              audience: "new-email",
              secureAccountUrl,
            }),
          ),
        ],
        { concurrency: "unbounded" },
      )

      expect(previous.text).toContain("this address will no longer get account email")
      expect(current.text).toContain("now uses this email address")
      for (const rendered of [previous, current]) {
        expect(rendered.subject).toBe("Your PistonPost email changed")
        expect(rendered.html).toContain(secureAccountUrl)
      }
    }),
  )

  it("gives the previous-address security job its own idempotency key", () => {
    const current = securityEmailJob("user-one", "event-one")
    const previous = securityEmailJob("user-one", "event-one", "previous-email")

    expect(previous.idempotencyKey).not.toBe(current.idempotencyKey)
    expect(Result.isSuccess(decodeEmailDeliveryJob(previous))).toBeTrue()
    // Jobs queued before the audience field existed still decode.
    expect(
      Result.isSuccess(
        decodeEmailDeliveryJob({
          version: 2,
          type: "email.security",
          idempotencyKey: "email.security:user-one:event-one",
          recipientUserId: "user-one",
          auditEventId: "event-one",
        }),
      ),
    ).toBeTrue()
  })

  effectTest("rejects expired and modified unsubscribe links", () =>
    Effect.gen(function* () {
      const secret = "test-only-unsubscribe-secret-at-least-32-characters"
      const now = yield* Clock.currentTimeMillis
      const expired = yield* signUnsubscribeToken("user-one", "comment-email", secret, now - 1)
      const current = yield* signUnsubscribeToken("user-one", "reply-email", secret)

      const expiredResult = yield* Effect.exit(verifyUnsubscribeToken(expired, secret))
      const modifiedResult = yield* Effect.exit(verifyUnsubscribeToken(`${current}changed`, secret))

      expect(Exit.isFailure(expiredResult)).toBeTrue()
      expect(Exit.isFailure(modifiedResult)).toBeTrue()
    }),
  )

  effectTest("maps malformed signed claims to a token error", () =>
    Effect.gen(function* () {
      const secret = "test-only-unsubscribe-secret-at-least-32-characters"
      const token = yield* signUnsubscribeToken("user-one", "comment-email", secret, Number.NaN)

      const result = yield* verifyUnsubscribeToken(token, secret).pipe(Effect.result)

      expect(Result.isFailure(result)).toBeTrue()
      if (Result.isFailure(result)) {
        expect(result.failure).toBeInstanceOf(UnsubscribeTokenError)
      }
    }),
  )
})
