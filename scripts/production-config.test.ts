import { describe, expect, test } from "bun:test"

import { Result } from "effect"

import { readProductionDeployInput } from "./production-config"

const input = {
  baseUrl: "https://post.pistonmaster.net",
  turnstileSiteKey: "production-site-key",
  d1DatabaseId: "11111111-1111-1111-1111-111111111111",
  secretsStoreId: "22222222222222222222222222222222",
  vapidPublicKey: "B".repeat(87),
}

const environment = {
  PRODUCTION_BASE_URL: input.baseUrl,
  PRODUCTION_TURNSTILE_SITE_KEY: input.turnstileSiteKey,
  PRODUCTION_D1_DATABASE_ID: input.d1DatabaseId,
  PRODUCTION_SECRETS_STORE_ID: input.secretsStoreId,
  PRODUCTION_VAPID_PUBLIC_KEY: input.vapidPublicKey,
}

function failureMessage(overrides: Readonly<Record<string, string>>) {
  const result = readProductionDeployInput({ ...environment, ...overrides })
  return Result.isFailure(result) ? result.failure.message : undefined
}

describe("readProductionDeployInput", () => {
  test("reads a valid production configuration", () => {
    expect(readProductionDeployInput(environment)).toEqual(Result.succeed(input))
  })

  test("requires a clean HTTPS production origin", () => {
    expect(failureMessage({ PRODUCTION_BASE_URL: "https://post.pistonmaster.net/path" })).toContain(
      "HTTPS origin",
    )
  })

  test("rejects a different HTTPS production origin", () => {
    expect(failureMessage({ PRODUCTION_BASE_URL: "https://example.com" })).toContain(
      "must be https://post.pistonmaster.net",
    )
  })

  test("rejects the committed Turnstile placeholder", () => {
    expect(
      failureMessage({ PRODUCTION_TURNSTILE_SITE_KEY: "replace-with-production-site-key" }),
    ).toContain("production Turnstile widget")
  })

  test("requires Cloudflare resource IDs", () => {
    expect(failureMessage({ PRODUCTION_D1_DATABASE_ID: "" })).toBe(
      "PRODUCTION_D1_DATABASE_ID is required for a production deployment.",
    )
    expect(failureMessage({ PRODUCTION_SECRETS_STORE_ID: "not-an-id" })).toBe(
      "PRODUCTION_SECRETS_STORE_ID must be a Cloudflare resource ID.",
    )
  })
})
