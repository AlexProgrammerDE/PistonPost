import { describe, expect } from "bun:test"

import { Cause, Deferred, Effect, Exit, Fiber, Option } from "effect"

import { effectTest } from "@/tests/effect-test"
import { runTestPromise } from "@/tests/run-test-effect"

import { MaintenanceError, runMaintenanceTasks } from "./maintenance-runner"
import { bindingOperation } from "./operation"

describe("scheduled maintenance lifetime", () => {
  effectTest("collects failures and defects after independent cleanup finishes", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<undefined>()
      const finish = yield* Deferred.make<undefined>()
      let cleaned = false
      let settled = false
      const result = yield* runMaintenanceTasks([
        { name: "failed", run: Effect.fail("provider-error") },
        { name: "defect", run: Effect.sync(() => decodeURIComponent("%")).pipe(Effect.asVoid) },
        {
          name: "cleanup",
          run: Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined)
            yield* Deferred.await(finish)
            cleaned = true
          }),
        },
      ]).pipe(
        Effect.exit,
        Effect.tap(() =>
          Effect.sync(() => {
            settled = true
          }),
        ),
        Effect.forkChild,
      )
      yield* Deferred.await(started)
      expect(settled).toBe(false)
      yield* Deferred.succeed(finish, undefined)
      const exit = yield* Fiber.join(result)
      expect(cleaned).toBe(true)
      expect(Exit.isFailure(exit)).toBe(true)
      if (!Exit.isFailure(exit)) return
      const failure = Cause.findErrorOption(exit.cause)
      expect(Option.isSome(failure)).toBe(true)
      if (Option.isNone(failure)) return
      const error = failure.value
      expect(error).toBeInstanceOf(MaintenanceError)
      expect(error.failures.map(({ task }) => task)).toEqual(["failed", "defect"])
      expect(Cause.hasFails(error.failures[0]?.cause ?? Cause.empty)).toBe(true)
      expect(Cause.hasDies(error.failures[1]?.cause ?? Cause.empty)).toBe(true)
    }),
  )

  effectTest(
    "caller cancellation stops interruptible work and waits for an executing binding",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<undefined>()
        const finish = yield* Deferred.make<undefined>()
        let readerStopped = false
        let settled = false
        const result = yield* runMaintenanceTasks([
          {
            name: "read",
            run: Effect.never.pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  readerStopped = true
                }),
              ),
            ),
          },
          {
            name: "write",
            run: bindingOperation("write", () =>
              runTestPromise(
                started.pipe(Deferred.succeed(undefined), Effect.andThen(Deferred.await(finish))),
              ),
            ),
          },
        ]).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              settled = true
            }),
          ),
          Effect.forkChild,
        )
        yield* Deferred.await(started)
        // The caller cancels without waiting, like an aborted request signal.
        yield* Fiber.interrupt(result).pipe(Effect.forkChild)
        yield* Effect.yieldNow
        expect(readerStopped).toBe(true)
        expect(settled).toBe(false)
        yield* Deferred.succeed(finish, undefined)
        const exit = yield* Fiber.await(result)
        expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true)
      }),
  )
})
