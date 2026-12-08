import { Effect, Result, Schema, SchemaIssue } from "effect"

import {
  AuthorizationError,
  ConflictError,
  InvalidCursorError,
  NotFoundError,
} from "@/domain/errors"
import { UnsubscribeTokenError } from "@/email/unsubscribe"
import {
  parseServerFunctionError,
  serverFunctionErrorSchema,
  ServerFunctionClientError,
  type ServerFunctionError,
} from "@/lib/server-function-error"
import { HUMAN_VERIFICATION_ERROR_MESSAGE } from "@/lib/turnstile"
import { StreamDirectUploadError } from "@/server/stream-direct-upload"
import { TurnstileVerificationError } from "@/server/turnstile"

export class ServerFunctionFailure extends Schema.TaggedError<
  ServerFunctionFailure,
  { readonly brand: unique symbol }
>()("ServerFunctionFailure", { error: serverFunctionErrorSchema, cause: Schema.Unknown }) {}

function failure(error: ServerFunctionError, cause: unknown = error) {
  return ServerFunctionFailure.make({ error, cause })
}

export function invalidInputFailure(message: string, issues: ServerFunctionErrorIssues = []) {
  return failure({ code: "INVALID_INPUT", message, issues })
}

export function unauthenticatedFailure(message = "Sign in to continue.") {
  return failure({ code: "UNAUTHENTICATED", message })
}

export function forbiddenFailure(message = "You do not have permission to do that.") {
  return failure({ code: "FORBIDDEN", message })
}

export function notFoundFailure(message: string) {
  return failure({ code: "NOT_FOUND", message })
}

export function conflictFailure(message: string) {
  return failure({ code: "CONFLICT", message })
}

export function rateLimitedFailure(message: string, retryAfterSeconds = 60) {
  return failure({ code: "RATE_LIMITED", message, retryAfterSeconds })
}

export function internalFailure(cause: unknown, message = "Something went wrong. Try again.") {
  return failure(
    {
      code: "INTERNAL_ERROR",
      message,
      requestId: crypto.randomUUID(),
    },
    cause,
  )
}

type ServerFunctionErrorIssues = {
  readonly path: string
  readonly message: string
}[]

function schemaIssues(error: Schema.SchemaError): ServerFunctionErrorIssues {
  return SchemaIssue.makeFormatterStandardSchemaV1()(error.issue)
    .issues.slice(0, 20)
    .map((issue) => ({
      path: (issue.path ?? []).map(String).join("."),
      message: issue.message.slice(0, 500),
    }))
}

export function normalizeServerFunctionFailure(cause: unknown) {
  if (Schema.is(ServerFunctionFailure)(cause)) return cause
  if (cause instanceof ServerFunctionClientError) return failure(cause.details, cause)
  const wireError = parseServerFunctionError(cause)
  if (wireError) return failure(wireError, cause)
  if (cause instanceof Schema.SchemaError) {
    return invalidInputFailure("Check the submitted values.", schemaIssues(cause))
  }
  return internalFailure(cause)
}

/** Project only declared public fields before TanStack serializes a thrown failure. */
export function publicServerFunctionError(cause: unknown) {
  const normalized = normalizeServerFunctionFailure(cause)
  // oxlint-disable-next-line effecttsgo/schema-sync -- projects an already-normalized failure in the synchronous error path.
  return Schema.decodeSync(serverFunctionErrorSchema, { errors: "all" })(normalized.error)
}

export function mapEffectFailure(cause: unknown) {
  if (Schema.is(ServerFunctionFailure)(cause)) return cause
  if (Schema.is(AuthorizationError)(cause)) {
    return cause.reason === "Authentication is required for this action."
      ? unauthenticatedFailure()
      : forbiddenFailure(cause.reason)
  }
  if (Schema.is(NotFoundError)(cause)) {
    return notFoundFailure(`The ${cause.entity} was not found.`)
  }
  if (Schema.is(InvalidCursorError)(cause)) {
    return invalidInputFailure("The pagination cursor is invalid.")
  }
  if (Schema.is(ConflictError)(cause)) {
    return conflictFailure(
      `This ${cause.entity} was changed in another tab or device. Reload the page and try again.`,
    )
  }
  if (Schema.is(TurnstileVerificationError)(cause)) {
    return cause.reason === "rejected"
      ? invalidInputFailure(HUMAN_VERIFICATION_ERROR_MESSAGE)
      : internalFailure(cause)
  }
  if (Schema.is(StreamDirectUploadError)(cause)) {
    return internalFailure(cause, "The video upload could not be started. Try again.")
  }
  if (Schema.is(UnsubscribeTokenError)(cause)) {
    return cause.message.startsWith("The link")
      ? invalidInputFailure(cause.message)
      : internalFailure(cause)
  }
  return internalFailure(cause)
}

export async function runServerEffect<Success, Failure>(
  effect: Effect.Effect<Success, Failure>,
  options?: { readonly signal?: AbortSignal },
) {
  const result = await Effect.runPromise(Effect.result(effect), options)
  if (Result.isFailure(result)) throw mapEffectFailure(result.failure)
  return result.success
}
