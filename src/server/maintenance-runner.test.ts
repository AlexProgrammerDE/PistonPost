import { describe, expect, test } from "bun:test"

import { Cause, Deferred, Effect, Exit, Option } from "effect"

import { MaintenanceError, runMaintenanceTasks } from "./maintenance-runner"
import { bindingOperation } from "./operation"

function bindingNotStarted() {
  throw new Error("Binding was not started")
}

describe("scheduled maintenance lifetime", () => {
  test("collects failures and defects after independent cleanup finishes", async () => {
    const started = Deferred.makeUnsafe<undefined>()
    const finish = Deferred.makeUnsafe<undefined>()
    let cleaned = false
    let settled = false
    const result = Effect.runPromiseExit(
      runMaintenanceTasks([
        { name: "failed", run: Effect.fail("provider-error") },
        { name: "defect", run: Effect.die(new Error("unexpected")) },
        {
          name: "cleanup",
          run: Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined)
            yield* Deferred.await(finish)
            cleaned = true
          }),
        },
      ]),
    ).then((exit) => {
      settled = true
      return exit
    })
    await started.pipe(Deferred.await, Effect.runPromise)
    expect(settled).toBe(false)
    await finish.pipe(Deferred.succeed(undefined), Effect.runPromise)
    const exit = await result
    expect(cleaned).toBe(true)
    expect(Exit.isFailure(exit)).toBe(true)
    if (!Exit.isFailure(exit)) return
    const error = exit.cause.pipe(Cause.findErrorOption, Option.getOrThrow)
    expect(error).toBeInstanceOf(MaintenanceError)
    expect(error.failures.map(({ task }) => task)).toEqual(["failed", "defect"])
    expect(Cause.hasFails(error.failures[0]?.cause ?? Cause.empty)).toBe(true)
    expect(Cause.hasDies(error.failures[1]?.cause ?? Cause.empty)).toBe(true)
  })

  test("caller cancellation stops interruptible work and waits for an executing binding", async () => {
    const started = Deferred.makeUnsafe<undefined>()
    let finish: () => void = bindingNotStarted
    const controller = new AbortController()
    let readerStopped = false
    let settled = false
    const result = Effect.runPromiseExit(
      runMaintenanceTasks([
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
          run: bindingOperation(
            "write",
            () =>
              new Promise<void>((resolve) => {
                finish = resolve
                started.pipe(Deferred.succeed(undefined), Effect.runSync)
              }),
          ),
        },
      ]),
      { signal: controller.signal },
    ).then((exit) => {
      settled = true
      return exit
    })
    await started.pipe(Deferred.await, Effect.runPromise)
    controller.abort()
    await Effect.runPromise(Effect.yieldNow)
    expect(readerStopped).toBe(true)
    expect(settled).toBe(false)
    finish()
    const exit = await result
    expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true)
  })
})
