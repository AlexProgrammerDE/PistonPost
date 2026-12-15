import { Effect, Schema } from "effect"

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
export class EmailBindingError extends Schema.TaggedError<
  EmailBindingError,
  { readonly brand: unique symbol }
>()("EmailBindingError", {}) {
  override get message() {
    return "Email delivery is not configured for this environment."
  }
}

export function requireEmailBinding(env: {
  readonly EMAIL?: SendEmail
}): Effect.Effect<SendEmail, EmailBindingError> {
  return env.EMAIL ? Effect.succeed(env.EMAIL) : Effect.fail(EmailBindingError.make({}))
}
