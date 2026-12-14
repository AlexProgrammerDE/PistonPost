import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { $ } from "bun"
import { Effect, Schema } from "effect"

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
class CheckGeneratedError extends Schema.TaggedError<
  CheckGeneratedError,
  { readonly brand: unique symbol }
>()("CheckGeneratedError", { message: Schema.String }) {}

const commandFailure = (cause: unknown) =>
  CheckGeneratedError.make({
    message: cause instanceof Error ? cause.message : "A generation command failed.",
  })

const run = <A>(command: () => Promise<A>) =>
  Effect.tryPromise({ try: command, catch: commandFailure })

const trackedStatus = run(() => $`git status --short --untracked-files=no`.text())

const checkGenerated = Effect.gen(function* () {
  const before = yield* trackedStatus
  yield* run(() => $`bun run cf:typegen`)
  yield* run(() => $`bun run build`)
  const after = yield* trackedStatus
  if (after !== before) {
    return yield* CheckGeneratedError.make({
      message: "Generated files are stale. Regenerate them and commit the result.",
    })
  }
  return undefined
})

NodeRuntime.runMain(checkGenerated)
