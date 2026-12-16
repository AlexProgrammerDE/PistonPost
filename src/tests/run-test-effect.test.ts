import { expect } from "bun:test"

import { Effect, Exit, FileSystem } from "effect"

import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import {
  failedRequest,
  runNodeTestPromise,
  runTestExit,
  runTestPromise,
} from "@/tests/run-test-effect"

effectTest("resolves with the value of the Effect", () =>
  Effect.gen(function* () {
    const value = yield* Effect.promise(() => runTestPromise(Effect.succeed("ready")))
    expect(value).toBe("ready")
  }),
)

effectTest("rejects with the original error of a failure or a defect", () =>
  Effect.gen(function* () {
    const failure = new Error("the server is offline")
    const failed = yield* Effect.fail(failure).pipe(runTestPromise, rejection)
    const died = yield* Effect.promise(() => failedRequest(failure)).pipe(runTestPromise, rejection)
    expect(failed).toBe(failure)
    expect(died).toBe(failure)
  }),
)

effectTest("wraps a failure that is not an Error", () =>
  Effect.gen(function* () {
    const failure = yield* Effect.fail("offline").pipe(runTestPromise, rejection)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).toHaveProperty("message", expect.stringContaining("offline"))
  }),
)

effectTest("resolves with the Exit of a failed Effect", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.promise(() => runTestExit(Effect.fail("offline")))
    expect(exit).toStrictEqual(Exit.fail("offline"))
  }),
)

effectTest("gives a Node test body the platform services and closes its scope", () =>
  Effect.gen(function* () {
    const events: string[] = []
    const exists = yield* Effect.promise(() =>
      runNodeTestPromise(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Effect.sync(() => events.push("released")))
          const fs = yield* FileSystem.FileSystem
          return yield* fs.exists(import.meta.filename)
        }),
      ),
    )
    expect(exists).toBe(true)
    expect(events).toStrictEqual(["released"])
  }),
)
