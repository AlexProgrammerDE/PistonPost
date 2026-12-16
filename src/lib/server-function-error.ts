import { Cause, Schema, Result } from "effect"

const messageSchema = Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(500))

const validationIssueSchema = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(500)),
  message: messageSchema,
})

const validationIssuesSchema = validationIssueSchema
  .pipe(Schema.Array, Schema.mutable)
  .check(Schema.isMaxLength(20))

export const serverFunctionErrorSchema = Schema.Union([
  Schema.Struct({
    code: Schema.Literal("INVALID_INPUT"),
    message: messageSchema,
    issues: validationIssuesSchema,
  }),
  Schema.Struct({ code: Schema.Literal("UNAUTHENTICATED"), message: messageSchema }),
  Schema.Struct({ code: Schema.Literal("FORBIDDEN"), message: messageSchema }),
  Schema.Struct({ code: Schema.Literal("NOT_FOUND"), message: messageSchema }),
  // A conflict with one input, such as a taken username, names that input in its issues.
  Schema.Struct({
    code: Schema.Literal("CONFLICT"),
    message: messageSchema,
    issues: Schema.optionalKey(validationIssuesSchema),
  }),
  Schema.Struct({
    code: Schema.Literal("RATE_LIMITED"),
    message: messageSchema,
    retryAfterSeconds: Schema.Finite.check(Schema.isInt())
      .check(Schema.isGreaterThan(0))
      .check(Schema.isLessThanOrEqualTo(86_400)),
  }),
  Schema.Struct({
    code: Schema.Literal("INTERNAL_ERROR"),
    message: messageSchema,
    requestId: Schema.String.check(Schema.isUUID()),
  }),
])

export type ServerFunctionError = (typeof serverFunctionErrorSchema)["Type"]

const serverFunctionErrorStatuses = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
} as const satisfies Record<ServerFunctionError["code"], number>

export function serverFunctionErrorStatus(error: ServerFunctionError) {
  return serverFunctionErrorStatuses[error.code]
}

/** A failed server function, as the browser sees it after the client middleware decoded it. */
export class ServerFunctionClientError extends Schema.TaggedError<
  ServerFunctionClientError,
  { readonly brand: unique symbol }
>()("ServerFunctionClientError", {
  details: serverFunctionErrorSchema,
  message: Schema.String,
}) {
  static fromDetails(details: ServerFunctionError) {
    return ServerFunctionClientError.make({ details, message: details.message })
  }

  get code(): ServerFunctionError["code"] {
    return this.details.code
  }
}

export const isServerFunctionClientError = Schema.is(ServerFunctionClientError)

/**
 * The message a server function declared for people to read, or undefined for internal failures and
 * errors that never reached the server. Callers show their own fallback in that case.
 */
export function userFacingServerMessage(error: unknown) {
  if (!isServerFunctionClientError(error) || error.code === "INTERNAL_ERROR") return undefined
  return error.message
}

export function parseServerFunctionError(value: unknown) {
  const parsed = Schema.decodeUnknownResult(serverFunctionErrorSchema, { errors: "all" })(value)
  return Result.isSuccess(parsed) ? parsed.success : null
}

/**
 * The error code of a failed server function. In the browser the client middleware has already
 * turned the failure into a ServerFunctionClientError; during server rendering it is the plain
 * public error object.
 */
export function serverFunctionErrorCode(error: unknown) {
  if (isServerFunctionClientError(error)) return error.code
  return parseServerFunctionError(error)?.code
}

export function toServerFunctionClientError(value: unknown) {
  const parsed = parseServerFunctionError(value)
  return parsed ? ServerFunctionClientError.fromDetails(parsed) : null
}

export function serverFunctionValidator<Schema extends Schema.ConstraintDecoder<unknown>>(
  schema: Schema,
) {
  return (input: Schema["Encoded"]): Schema["Type"] =>
    // oxlint-disable-next-line effecttsgo/schema-sync -- TanStack validators return the decoded input and throw on failure.
    Schema.decodeUnknownSync(schema, { errors: "all" })(input)
}

const MAX_QUERY_RETRIES = 3

/**
 * Retries a failed query only when another attempt could succeed. Declared client errors, such as an
 * invalid cursor, fail the same way every time, and rate limits should not be retried right away.
 */
export function shouldRetryQuery(failureCount: number, error: unknown) {
  if (isServerFunctionClientError(error) && error.code !== "INTERNAL_ERROR") return false
  return failureCount < MAX_QUERY_RETRIES
}

const isMissingRoute = Schema.is(Schema.Struct({ isNotFound: Schema.Literal(true) }))

/** Keep router control flow and transport errors intact at the Promise boundary. */
export function transportFailure(
  cause: unknown,
): Error | Response | { readonly isNotFound: boolean } {
  return cause instanceof Error || cause instanceof Response || isMissingRoute(cause)
    ? cause
    : new Cause.UnknownError(cause, "Server function request failed")
}
