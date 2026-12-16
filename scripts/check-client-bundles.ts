import { fileURLToPath } from "node:url"

import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Config, Console, Effect, Schema, Stream } from "effect"

const clientDirectory = fileURLToPath(
  new URL("../.cloudflare/output/v1/workers/default/assets/assets", import.meta.url),
)
const serviceWorker = Bun.file(
  new URL("../.cloudflare/output/v1/workers/default/assets/push-sw.js", import.meta.url),
)
const forbiddenMarkers = ["@/db", "cloudflare:workers"]

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
class CheckClientBundlesError extends Schema.TaggedError<
  CheckClientBundlesError,
  { readonly brand: unique symbol }
>()("CheckClientBundlesError", { message: Schema.String }) {}

const failure = (message: string) => CheckClientBundlesError.make({ message })

const readFailure = (message: string) => (cause: unknown) =>
  failure(cause instanceof Error ? `${message}: ${cause.message}` : message)

const read = <A>(message: string, operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: readFailure(message) })

const checkClientBundles = Effect.gen(function* () {
  const serviceWorkerExists = yield* read("Could not read the service worker", () =>
    serviceWorker.exists(),
  )
  if (!serviceWorkerExists || serviceWorker.size === 0) {
    return yield* failure("The Cloudflare deployment is missing its service worker.")
  }

  const paths = yield* Stream.fromAsyncIterable(
    new Bun.Glob("**/*.js").scan({ cwd: clientDirectory, absolute: true }),
    readFailure("Could not list client bundles"),
  ).pipe(Stream.runCollect)
  const files = paths.map((path) => ({ path, bytes: Bun.file(path).size }))

  if (files.length === 0) {
    return yield* failure("No production client JavaScript bundles were found.")
  }

  const localSecrets = Bun.file(new URL("../.dev.vars", import.meta.url))
  const localSecretsExists = yield* read("Could not read .dev.vars", () => localSecrets.exists())
  const secretValues = localSecretsExists
    ? (yield* read("Could not read .dev.vars", () => localSecrets.text()))
        .split(/\r?\n/u)
        .map((line) => line.slice(line.indexOf("=") + 1).trim())
        .filter((value) => value.length >= 8)
    : []

  const totalBytes = files.reduce((total, file) => total + file.bytes, 0)

  // The deploy workflow builds again with a different Vite mode after the CI gate.
  // Verify that this final build includes the configured public analytics settings.
  const markers = new Map<string, string>()
  if (Bun.argv.includes("--production-analytics")) {
    for (const name of ["VITE_PUBLIC_POSTHOG_HOST", "VITE_PUBLIC_POSTHOG_KEY"]) {
      const value = (yield* Config.String(name)).trim()
      if (!value) return yield* failure(`${name} is empty in the production build.`)
      markers.set(name, value)
    }
  }

  yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const source = yield* read(`Could not read ${file.path}`, () => Bun.file(file.path).text())
        const marker = forbiddenMarkers.find((candidate) => source.includes(candidate))
        if (marker) {
          return yield* failure(`Server-only marker ${marker} leaked into ${file.path}.`)
        }
        if (secretValues.some((secret) => source.includes(secret))) {
          return yield* failure(`A local secret value leaked into ${file.path}.`)
        }
        for (const [name, value] of markers) {
          if (source.includes(value)) markers.delete(name)
        }
        return undefined
      }),
    { concurrency: "unbounded", discard: true },
  )

  if (markers.size > 0) {
    return yield* failure(
      `Missing production settings in the client bundles: ${Array.from(markers.keys()).join(", ")}.`,
    )
  }

  yield* Console.log(
    `Client bundle boundary passed: ${files.length.toString()} chunks, ${totalBytes.toString()} bytes.`,
  )
  return undefined
})

NodeRuntime.runMain(checkClientBundles)
