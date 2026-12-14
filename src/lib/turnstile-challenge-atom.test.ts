import { describe, expect, mock } from "bun:test"

import type { TurnstileInstance } from "@marsidev/react-turnstile"
import { Effect, Exit, Fiber, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"

import { appRuntime } from "@/lib/atom-runtime"
import { HUMAN_VERIFICATION_ERROR_MESSAGE, TURNSTILE_ACTIONS } from "@/lib/turnstile"
import { runChallengeAtom } from "@/lib/turnstile-challenge-atom"
import { effectTest } from "@/tests/effect-test"

const challengeAtom = runChallengeAtom(TURNSTILE_ACTIONS.createPost)
const adjustClockAtom = appRuntime.fn((millis: number) => TestClock.adjust(millis))

const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    }),
)

function testRegistry() {
  const registry = AtomRegistry.make({
    initialValues: [[appRuntime.layer, Layer.merge(FetchHttpClient.layer, TestClock.layer())]],
  })
  registry.mount(adjustClockAtom)
  return registry
}

function widget(response: Promise<string>) {
  return {
    reset: mock(() => undefined),
    execute: mock(() => undefined),
    getResponsePromise: mock(() => response),
  }
}

/** Starts a challenge and gives a fiber with its outcome. */
function run(
  registry: AtomRegistry.AtomRegistry,
  refs: {
    readonly widget: { current: TurnstileInstance | null }
    readonly pending: { current: (() => void) | null }
  },
) {
  return Effect.sync(() => {
    registry.set(challengeAtom, refs)
  }).pipe(
    Effect.andThen(
      AtomRegistry.getResult(registry, challengeAtom, { suspendOnWaiting: true }).pipe(
        Effect.exit,
        Effect.forkChild({ startImmediately: true }),
      ),
    ),
  )
}

function failureMessage(exit: Exit.Exit<string, unknown>) {
  if (Exit.isSuccess(exit)) return null
  const error = exit.cause.reasons[0]
  return error?._tag === "Fail" && error.error instanceof Error ? error.error.message : null
}

describe("turnstile challenge atom", () => {
  effectTest("waits for the widget to render, then gives its token", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const instance = widget(Promise.resolve("token"))
      const refs = { widget: { current: null }, pending: { current: null } }
      const outcome = yield* run(registry, refs)
      yield* settle
      expect(instance.execute).not.toHaveBeenCalled()

      Object.assign(refs.widget, { current: instance })
      registry.set(adjustClockAtom, 100)
      const exit = yield* Fiber.join(outcome)
      expect(exit).toEqual(Exit.succeed("token"))
      expect(instance.reset).toHaveBeenCalledTimes(1)
      expect(instance.execute).toHaveBeenCalledTimes(1)
      expect(refs.pending.current).toBeNull()
    }),
  )

  effectTest("fails when the widget does not render within ten seconds", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const outcome = yield* run(registry, {
        widget: { current: null },
        pending: { current: null },
      })
      yield* settle
      registry.set(adjustClockAtom, 9999)
      yield* settle
      registry.set(adjustClockAtom, 1)
      const exit = yield* Fiber.join(outcome)
      expect(failureMessage(exit)).toBe(HUMAN_VERIFICATION_ERROR_MESSAGE)
    }),
  )

  effectTest("fails and resets the widget when the widget reports an error", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const instance = widget(
        new Promise<string>(() => {
          // The widget never answers.
        }),
      )
      const refs = {
        widget: { current: instance as unknown as TurnstileInstance },
        pending: { current: null as (() => void) | null },
      }
      const outcome = yield* run(registry, refs)
      yield* settle
      expect(refs.pending.current).not.toBeNull()

      refs.pending.current?.()
      const exit = yield* Fiber.join(outcome)
      expect(failureMessage(exit)).toBe(HUMAN_VERIFICATION_ERROR_MESSAGE)
      expect(instance.reset).toHaveBeenCalledTimes(2)
      expect(refs.pending.current).toBeNull()
    }),
  )

  effectTest("fails with the same message when the response times out", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const instance = widget(Promise.reject(new Error("timeout")))
      const outcome = yield* run(registry, {
        widget: { current: instance as unknown as TurnstileInstance },
        pending: { current: null },
      })
      const exit = yield* Fiber.join(outcome)
      expect(failureMessage(exit)).toBe(HUMAN_VERIFICATION_ERROR_MESSAGE)
      expect(instance.reset).toHaveBeenCalledTimes(2)
    }),
  )
})
