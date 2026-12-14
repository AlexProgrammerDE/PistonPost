import { Effect, Option } from "effect"

import { createD1Database } from "@/db/d1-database"
import type { AppRequestContext } from "@/server"
import { readUnsubscribeKeyring } from "@/server/email-config"
import { applyUnsubscribeToken } from "@/server/email-preference-service"
import { logError } from "@/server/error-log"
import { routeHandler } from "@/server/request-effect"

function unsubscribeResponse(status: 204 | 400 | 415 | 500) {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  })
}

function requestMediaType(request: Request) {
  return request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
}

export const parseOneClickUnsubscribeRequest = Effect.fn("EmailOneClick.parseRequest")(function* (
  request: Request,
) {
  const type = requestMediaType(request)
  if (type !== "application/x-www-form-urlencoded" && type !== "multipart/form-data") {
    return { kind: "invalid", status: 415 } as const
  }

  const token = new URL(request.url).searchParams.get("token")
  if (!token || token.length > 4096) return { kind: "invalid", status: 400 } as const

  // A body that is not valid form data is an invalid request.
  const body = yield* Effect.tryPromise({
    try: () => request.formData(),
    catch: () => "unreadable-form" as const,
  }).pipe(Effect.option)
  if (Option.isNone(body)) return { kind: "invalid", status: 400 } as const
  const fields = [...body.value.entries()]
  if (
    fields.length !== 1 ||
    fields[0]?.[0] !== "List-Unsubscribe" ||
    fields[0][1] !== "One-Click"
  ) {
    return { kind: "invalid", status: 400 } as const
  }
  return { kind: "valid", token } as const
})

const oneClickUnsubscribe = Effect.fn("EmailOneClick.unsubscribe")(function* (
  request: Request,
  context: AppRequestContext,
) {
  const parsed = yield* parseOneClickUnsubscribeRequest(request)
  if (parsed.kind === "invalid") return unsubscribeResponse(parsed.status)

  return yield* Effect.gen(function* () {
    const keyring = yield* readUnsubscribeKeyring(context.env.EMAIL_UNSUBSCRIBE_SECRET)
    yield* applyUnsubscribeToken(
      createD1Database(context.env.DB),
      parsed.token,
      keyring.verificationKeys,
      "one-click",
    )
    return unsubscribeResponse(204)
  }).pipe(
    Effect.catchTag("UnsubscribeTokenError", () => Effect.succeed(unsubscribeResponse(400))),
    Effect.catchCause(() =>
      Effect.sync(() => {
        logError("email.unsubscribe.failed")
        return unsubscribeResponse(500)
      }),
    ),
  )
})

/** HTTP boundary for one-click unsubscribe requests from mail clients. */
export const handleOneClickUnsubscribe = routeHandler(
  ({ request, context }: { request: Request; context: AppRequestContext }) =>
    oneClickUnsubscribe(request, context),
)
