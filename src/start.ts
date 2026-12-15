import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start"
import { Effect, Option, Schema } from "effect"

import type { ServerFunctionError } from "@/lib/server-function-error"
import { runServerEffect } from "@/server/server-function-failure"
import { serverFunctionErrorMiddleware } from "@/server/server-function-middleware"

const serverFunctionCsrfMiddleware = createCsrfMiddleware({
  filter: (context) => context.handlerType === "serverFn",
})

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/**
 * Returns a 400 response when a server function payload is not valid JSON. TanStack Start decodes the
 * payload outside function middleware and reports the parse failure as a 500, so check it first.
 */
export const malformedServerFunctionPayload = Effect.fn("Start.malformedPayload")(function* (
  request: Request,
) {
  const contentType = request.headers.get("Content-Type") ?? ""
  // Start ignores an empty GET payload but always parses a JSON body.
  const payload =
    request.method === "GET"
      ? new URL(request.url).searchParams.get("payload") || null
      : contentType.includes("application/json")
        ? yield* Effect.tryPromise({
            try: () => request.clone().text(),
            catch: () => "unreadable" as const,
          }).pipe(Effect.option)
        : null
  if (payload === null) return null
  const body = typeof payload === "string" ? Option.some(payload) : payload
  if (Option.isSome(body) && Option.isSome(decodeJson(body.value))) return null
  const error: ServerFunctionError = {
    code: "INVALID_INPUT",
    message: "The request payload could not be read.",
    issues: [],
  }
  return Response.json(error, { status: 400, headers: { "Cache-Control": "no-store" } })
})

const serverFunctionPayloadMiddleware = createMiddleware().server(
  ({ request, handlerType, next }) => {
    if (handlerType !== "serverFn") return next()
    return runServerEffect(
      malformedServerFunctionPayload(request).pipe(
        Effect.filterOrElse(
          (response): response is Response => response !== null,
          // `next` may settle synchronously.
          () => Effect.promise(() => Promise.resolve(next())),
        ),
      ),
    )
  },
)

export const startInstance = createStart(() => ({
  requestMiddleware: [serverFunctionCsrfMiddleware, serverFunctionPayloadMiddleware],
  functionMiddleware: [serverFunctionErrorMiddleware],
}))
