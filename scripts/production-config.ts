import { Result, Schema } from "effect"

export const secretBindings = [
  "BETTER_AUTH_API_KEY",
  "BETTER_AUTH_SECRET",
  "EMAIL_UNSUBSCRIBE_SECRET",
  "TURNSTILE_SECRET",
  "STREAM_WEBHOOK_SECRET",
  "STREAM_ACCOUNT_ID",
  "STREAM_API_TOKEN",
  "VAPID_PRIVATE_KEY",
]
const productionOrigin = "https://post.pistonmaster.net"
export type ProductionDeployInput = {
  readonly baseUrl: string
  readonly turnstileSiteKey: string
  readonly d1DatabaseId: string
  readonly secretsStoreId: string
  readonly vapidPublicKey: string
}

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
export class ProductionConfigError extends Schema.TaggedError<
  ProductionConfigError,
  { readonly brand: unique symbol }
>()("ProductionConfigError", { message: Schema.String }) {}

function invalid(message: string) {
  return Result.fail(ProductionConfigError.make({ message }))
}

function requiredEnvironmentVariable(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): Result.Result<string, ProductionConfigError> {
  const value = environment[name]?.trim()
  return value ? Result.succeed(value) : invalid(`${name} is required for a production deployment.`)
}

function resourceId(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): Result.Result<string, ProductionConfigError> {
  return Result.flatMap(requiredEnvironmentVariable(environment, name), (value) =>
    /^[a-f\d-]{32,36}$/iu.test(value)
      ? Result.succeed(value)
      : invalid(`${name} must be a Cloudflare resource ID.`),
  )
}

/** Reads and validates the production deployment settings. */
export function readProductionDeployInput(
  environment: Readonly<Record<string, string | undefined>>,
): Result.Result<ProductionDeployInput, ProductionConfigError> {
  return Result.gen(function* () {
    const baseUrl = yield* requiredEnvironmentVariable(environment, "PRODUCTION_BASE_URL")
    const parsedBaseUrl = URL.parse(baseUrl)
    if (
      parsedBaseUrl?.protocol !== "https:" ||
      parsedBaseUrl.pathname !== "/" ||
      parsedBaseUrl.search ||
      parsedBaseUrl.hash ||
      parsedBaseUrl.port
    ) {
      return yield* invalid(
        "PRODUCTION_BASE_URL must be an HTTPS origin without a path, query, or port.",
      )
    }
    if (parsedBaseUrl.origin !== productionOrigin) {
      return yield* invalid(`PRODUCTION_BASE_URL must be ${productionOrigin}.`)
    }

    const turnstileSiteKey = yield* requiredEnvironmentVariable(
      environment,
      "PRODUCTION_TURNSTILE_SITE_KEY",
    )
    if (
      turnstileSiteKey.startsWith("replace-with-") ||
      turnstileSiteKey === "1x00000000000000000000AA"
    ) {
      return yield* invalid(
        "PRODUCTION_TURNSTILE_SITE_KEY must use the production Turnstile widget.",
      )
    }
    const vapidPublicKey = yield* requiredEnvironmentVariable(
      environment,
      "PRODUCTION_VAPID_PUBLIC_KEY",
    )
    if (!/^[A-Za-z0-9_-]{80,100}$/u.test(vapidPublicKey)) {
      return yield* invalid("PRODUCTION_VAPID_PUBLIC_KEY must be a URL-safe VAPID public key.")
    }

    return {
      baseUrl: parsedBaseUrl.origin,
      turnstileSiteKey,
      d1DatabaseId: yield* resourceId(environment, "PRODUCTION_D1_DATABASE_ID"),
      secretsStoreId: yield* resourceId(environment, "PRODUCTION_SECRETS_STORE_ID"),
      vapidPublicKey,
    }
  })
}
