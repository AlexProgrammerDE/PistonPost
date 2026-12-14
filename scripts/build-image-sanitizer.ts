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

const copyGeneratedFile = Effect.fn("BuildImageSanitizer.copyFile")(function* (
  filename: (typeof generatedFiles)[number],
) {
  const source = new URL(filename, generatedPackage)
  const exists = yield* Effect.promise(() => Bun.file(source).exists())
  if (!exists) return yield* failure(`wasm-pack did not generate ${filename}`)
  yield* Effect.promise(() => Bun.write(new URL(filename, checkedInPackage), Bun.file(source)))
  return undefined
})

const buildImageSanitizer = Effect.gen(function* () {
  const build = yield* Effect.sync(() =>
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
  )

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
