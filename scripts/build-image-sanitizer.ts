import { fileURLToPath } from "node:url"

import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Effect, Schema } from "effect"

const repositoryRoot = new URL("../", import.meta.url)
const generatedPackage = new URL("../wasm/image-sanitizer/pkg/", import.meta.url)
const checkedInPackage = new URL("../src/lib/uploads/image-sanitizer-wasm/", import.meta.url)
const generatedFiles = [
  "package.json",
  "pistonpost_image_sanitizer.d.ts",
  "pistonpost_image_sanitizer.js",
  "pistonpost_image_sanitizer_bg.wasm",
  "pistonpost_image_sanitizer_bg.wasm.d.ts",
] as const

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
class BuildImageSanitizerError extends Schema.TaggedError<
  BuildImageSanitizerError,
  { readonly brand: unique symbol }
>()("BuildImageSanitizerError", { message: Schema.String }) {}

const failure = (message: string) => BuildImageSanitizerError.make({ message })

const fileOperation = <A>(message: string, operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) => failure(cause instanceof Error ? `${message}: ${cause.message}` : message),
  })

const copyGeneratedFile = Effect.fn("BuildImageSanitizer.copyFile")(function* (
  filename: (typeof generatedFiles)[number],
) {
  const source = new URL(filename, generatedPackage)
  const exists = yield* fileOperation(`Could not read ${filename}`, () => Bun.file(source).exists())
  if (!exists) return yield* failure(`wasm-pack did not generate ${filename}`)
  yield* fileOperation(`Could not copy ${filename}`, () =>
    Bun.write(new URL(filename, checkedInPackage), Bun.file(source)),
  )
  return undefined
})

const buildImageSanitizer = Effect.gen(function* () {
  const build = yield* Effect.try({
    try: () =>
      Bun.spawn(
        [
          process.execPath,
          "x",
          "wasm-pack",
          "build",
          "wasm/image-sanitizer",
          "--target",
          "web",
          "--out-dir",
          "pkg",
          "--release",
        ],
        {
          cwd: fileURLToPath(repositoryRoot),
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
        },
      ),
    catch: (cause) =>
      failure(
        cause instanceof Error
          ? `Could not start wasm-pack: ${cause.message}`
          : "Could not start wasm-pack",
      ),
  })

  const exitCode = yield* Effect.promise(() => build.exited)
  if (exitCode !== 0) {
    return yield* failure(`wasm-pack exited with code ${exitCode.toString()}`)
  }

  yield* Effect.forEach(generatedFiles, copyGeneratedFile, {
    concurrency: "unbounded",
    discard: true,
  })
  return undefined
})

NodeRuntime.runMain(buildImageSanitizer)
