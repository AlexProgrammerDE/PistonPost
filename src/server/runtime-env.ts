import { Effect, Schema } from "effect"

const runtimeConfigSchema = Schema.Struct({
  APP_ENV: Schema.Literals(["development", "preview", "production"]),
  // Dash and Sentinel call the hosted Better Auth service. Local development disables them
  // because it has no real API key.
  BETTER_AUTH_INFRA: Schema.Literals(["enabled", "disabled"]),
  PUBLIC_APP_URL: Schema.URLFromString,
})

export type RuntimeConfig = typeof runtimeConfigSchema.Type

export type RuntimeEnv = {
  readonly bindings: Cloudflare.Env
  readonly config: RuntimeConfig
}

export function decodeRuntimeConfig(input: unknown) {
  return Schema.decodeUnknownEffect(runtimeConfigSchema)(input, { errors: "all" })
}

/** A bad deployment config is a defect: the Worker cannot serve any request with it. */
export const resolveRuntimeEnv = Effect.fn("RuntimeEnv.resolve")(function* (
  bindings: Cloudflare.Env,
) {
  const config = yield* decodeRuntimeConfig(bindings).pipe(Effect.orDie)
  return { bindings, config } satisfies RuntimeEnv
})
