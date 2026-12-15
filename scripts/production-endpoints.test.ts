import { describe, expect } from "bun:test"

import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem, Path } from "effect"

import { effectTest } from "@/tests/effect-test"

const repositoryRoot = new URL("..", import.meta.url).pathname

// PistonPost itself, its PostHog proxy, PostHog, Better Auth's hosted telemetry and Cloudflare Web
// Analytics.
const productionHost =
  /(^|[./])(pistonmaster\.net|posthog\.com|better-auth\.com|cloudflareinsights\.com)\b/u

const telemetrySettings = [
  "VITE_PUBLIC_BETTER_AUTH_IDENTIFY_URL",
  "VITE_PUBLIC_POSTHOG_HOST",
  "VITE_PUBLIC_POSTHOG_KEY",
]

// Vite, Bun and `cf dev` load these files outside production builds. `*.local` files are personal
// overrides that stay out of version control.
function isLocalEnvFile(name: string) {
  return (
    (name === ".env" || name.startsWith(".env.") || name.startsWith(".dev.vars")) &&
    name !== ".env.production" &&
    !name.endsWith(".local")
  )
}

function parseEnv(text: string) {
  return text.split("\n").flatMap((line) => {
    const trimmed = line.trim()
    const separator = trimmed.indexOf("=")
    if (!trimmed || trimmed.startsWith("#") || separator < 1) return []
    return [[trimmed.slice(0, separator).trim(), trimmed.slice(separator + 1).trim()] as const]
  })
}

const readEnvFile = Effect.fn("readEnvFile")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(repositoryRoot, name))
  return parseEnv(text)
})

describe("env files", () => {
  effectTest(
    "keep production analytics and telemetry out of development and tests",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const files = yield* fs.readDirectory(repositoryRoot)
        const settingsByFile = yield* Effect.forEach(
          files.filter((name) => isLocalEnvFile(name)),
          (name) =>
            readEnvFile(name).pipe(
              Effect.map((settings) => settings.map(([key, value]) => ({ name, key, value }))),
            ),
          { concurrency: "unbounded" },
        )
        const entries = settingsByFile.flat()

        expect(entries.filter(({ key }) => telemetrySettings.includes(key))).toEqual([])
        expect(entries.filter(({ value }) => productionHost.test(value))).toEqual([])
      }),
    { layer: NodeServices.layer },
  )

  effectTest(
    "keep production analytics in production builds",
    () =>
      Effect.gen(function* () {
        const production = yield* readEnvFile(".env.production")
        const settings = new Map(production)
        for (const setting of telemetrySettings) expect(settings.get(setting)).toBeTruthy()
      }),
    { layer: NodeServices.layer },
  )
})
