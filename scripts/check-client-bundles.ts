import { fileURLToPath } from "node:url"

import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Effect, Schema, Stream } from "effect"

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

const toError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)))

const checkClientBundles = Effect.gen(function* () {
  const serviceWorkerExists = yield* Effect.promise(() => serviceWorker.exists())
  if (!serviceWorkerExists || serviceWorker.size === 0) {
    return yield* failure("The Cloudflare deployment is missing its service worker.")
  }

  const paths = yield* Stream.fromAsyncIterable(
    new Bun.Glob("**/*.js").scan({ cwd: clientDirectory, absolute: true }),
    toError,
  ).pipe(Stream.runCollect)
  const files = paths.map((path) => ({ path, bytes: Bun.file(path).size }))

  if (files.length === 0) {
    return yield* failure("No production client JavaScript bundles were found.")
  }

  const localSecrets = Bun.file(new URL("../.dev.vars", import.meta.url))
  const localSecretsExists = yield* Effect.promise(() => localSecrets.exists())
  const secretValues = localSecretsExists
    ? (yield* Effect.promise(() => localSecrets.text()))
        .split(/\r?\n/u)
        .map((line) => line.slice(line.indexOf("=") + 1).trim())
        .filter((value) => value.length >= 8)
    : []

  const totalBytes = files.reduce((total, file) => total + file.bytes, 0)

  yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const source = yield* Effect.promise(() => Bun.file(file.path).text())
        const marker = forbiddenMarkers.find((candidate) => source.includes(candidate))
        if (marker) {
          return yield* failure(`Server-only marker ${marker} leaked into ${file.path}.`)
        }
        if (secretValues.some((secret) => source.includes(secret))) {
          return yield* failure(`A local secret value leaked into ${file.path}.`)
        }
        return undefined
      }),
    { concurrency: "unbounded", discard: true },
  )

  process.stdout.write(
    `Client bundle boundary passed: ${files.length.toString()} chunks, ${totalBytes.toString()} bytes.\n`,
  )
  return undefined
})

NodeRuntime.runMain(checkClientBundles)
