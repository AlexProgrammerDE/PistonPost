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

/** An executing binding operation must settle before its owner can finish. */
export function bindingOperation<A>(operation: string, task: () => A | PromiseLike<A>) {
  return Effect.tryPromise({
    try: () => Promise.resolve(task()),
    catch: (cause) => OperationError.make({ operation, cause }),
  }).pipe(Effect.uninterruptible)
}
