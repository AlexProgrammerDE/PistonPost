import { describe, expect } from "bun:test"

import { Effect, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { decodeRuntimeConfig } from "./runtime-env"

function rejects(input: unknown) {
  return Effect.gen(function* () {
    const error = yield* Effect.flip(decodeRuntimeConfig(input))
    expect(Schema.isSchemaError(error)).toBe(true)
  })
}

describe("decodeRuntimeConfig", () => {
  effectTest("parses the committed runtime variables", () =>
    Effect.gen(function* () {
      const config = yield* decodeRuntimeConfig({
        APP_ENV: "preview",
        BETTER_AUTH_INFRA: "enabled",
        PUBLIC_APP_URL: "https://staging.post.pistonmaster.net",
      })

      expect(config.APP_ENV).toBe("preview")
      expect(config.PUBLIC_APP_URL.hostname).toBe("staging.post.pistonmaster.net")
    }),
  )

  effectTest("rejects malformed public URLs", () =>
    rejects({
      APP_ENV: "production",
      BETTER_AUTH_INFRA: "enabled",
      PUBLIC_APP_URL: "not a URL",
    }),
  )

  effectTest("requires an explicit Better Auth infrastructure state", () =>
    Effect.gen(function* () {
      const base = { APP_ENV: "development", PUBLIC_APP_URL: "http://localhost:3000" }

      const config = yield* decodeRuntimeConfig({ ...base, BETTER_AUTH_INFRA: "disabled" })
      expect(config.BETTER_AUTH_INFRA).toBe("disabled")
      yield* rejects(base)
      yield* rejects({ ...base, BETTER_AUTH_INFRA: "true" })
    }),
  )
})
