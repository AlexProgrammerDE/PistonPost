import { isAPIError } from "better-auth/api"
import { Effect, Schema } from "effect"

export class OperationError extends Schema.TaggedError<
  OperationError,
  { readonly brand: unique symbol }
>()("OperationError", { operation: Schema.String, cause: Schema.Unknown }) {}

/** A database driver call failed. The operation names the query. */
export class DatabaseError extends Schema.TaggedError<
  DatabaseError,
  { readonly brand: unique symbol }
>()("DatabaseError", { operation: Schema.String, cause: Schema.Unknown }) {}

/** A Better Auth API endpoint answered with an error status. */
export class AuthApiError extends Schema.TaggedError<
  AuthApiError,
  { readonly brand: unique symbol }
>()("AuthApiError", {
  operation: Schema.String,
  status: Schema.Finite,
  message: Schema.String,
}) {}

/** An executing binding operation must settle before its owner can finish. */
export function bindingOperation<A>(operation: string, task: () => A | PromiseLike<A>) {
  return Effect.tryPromise({
    try: () => Promise.resolve(task()),
    catch: (cause) => OperationError.make({ operation, cause }),
  }).pipe(Effect.uninterruptible)
}

/**
 * Calls a Better Auth `auth.api` endpoint. Its `APIError` keeps the HTTP status and message. Any
 * other failure is an `OperationError`. The call settles before its owner can finish.
 */
export function authApiOperation<A>(operation: string, call: () => Promise<A>) {
  return Effect.tryPromise({
    try: call,
    catch: (cause) =>
      isAPIError(cause)
        ? AuthApiError.make({ operation, status: cause.statusCode, message: cause.message })
        : OperationError.make({ operation, cause }),
  }).pipe(Effect.uninterruptible)
}
