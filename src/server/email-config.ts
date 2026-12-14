import { Effect, Schema } from "effect"

const unsubscribeKeyringSchema = Schema.Struct({
  current: Schema.String.check(Schema.isMinLength(32)).check(Schema.isMaxLength(4096)),
  previous: Schema.String.check(Schema.isMinLength(32))
    .check(Schema.isMaxLength(4096))
    .pipe(Schema.Array, Schema.mutable)
    .check(Schema.isMaxLength(2))
    .pipe(Schema.withDecodingDefaultType(Effect.sync(() => []))),
})

export class EmailConfigError extends Schema.TaggedError<
  EmailConfigError,
  { readonly brand: unique symbol }
>()("EmailConfigError", { message: Schema.String, cause: Schema.optional(Schema.Unknown) }) {}

const unavailable = "Email configuration EMAIL_UNSUBSCRIBE_SECRET is unavailable."

export const readUnsubscribeKeyring = Effect.fn("EmailConfig.readUnsubscribeKeyring")(function* (
  binding: string | SecretsStoreSecret,
) {
  const secret =
    typeof binding === "string"
      ? binding
      : yield* Effect.tryPromise({
          try: () => binding.get(),
          catch: (cause) => EmailConfigError.make({ message: unavailable, cause }),
        })
  const value = secret.trim()
  if (!value) return yield* EmailConfigError.make({ message: unavailable })
  if (!value.startsWith("{")) {
    if (value.length < 32)
      return yield* EmailConfigError.make({
        message: "EMAIL_UNSUBSCRIBE_SECRET must be at least 32 characters.",
      })
    return { current: value, verificationKeys: [value] } as const
  }

  const parsed = yield* Schema.decodeEffect(Schema.fromJsonString(unsubscribeKeyringSchema), {
    errors: "all",
  })(value).pipe(
    Effect.mapError((cause) =>
      EmailConfigError.make({ message: "EMAIL_UNSUBSCRIBE_SECRET is not a valid keyring.", cause }),
    ),
  )
  const verificationKeys: [string, ...string[]] = [
    parsed.current,
    ...new Set(parsed.previous.filter((key) => key !== parsed.current)),
  ]
  return {
    current: parsed.current,
    verificationKeys,
  } as const
})
