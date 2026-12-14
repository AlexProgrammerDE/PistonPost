import { describe, expect, mock, test } from "bun:test"

import type { TurnstileInstance } from "@marsidev/react-turnstile"
import { Effect, Exit, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"

import { appRuntime } from "@/lib/atom-runtime"
import { HUMAN_VERIFICATION_ERROR_MESSAGE, TURNSTILE_ACTIONS } from "@/lib/turnstile"
import { runChallengeAtom } from "@/lib/turnstile-challenge-atom"

const challengeAtom = runChallengeAtom(TURNSTILE_ACTIONS.createPost)
const adjustClockAtom = appRuntime.fn((millis: number) => TestClock.adjust(millis))

function settle() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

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

/** Starts a challenge and gives its outcome once it settles. */
function run(
  registry: AtomRegistry.AtomRegistry,
  refs: {
    readonly widget: { current: TurnstileInstance | null }
    readonly pending: { current: (() => void) | null }
  },
) {
  registry.set(challengeAtom, refs)
  return Effect.runPromiseExit(
    AtomRegistry.getResult(registry, challengeAtom, { suspendOnWaiting: true }),
  )
}

function failureMessage(exit: Exit.Exit<string, unknown>) {
  if (Exit.isSuccess(exit)) return null
  const error = exit.cause.reasons[0]
  return error?._tag === "Fail" && error.error instanceof Error ? error.error.message : null
}

describe("turnstile challenge atom", () => {
  test("waits for the widget to render, then gives its token", async () => {
    const registry = testRegistry()
    const instance = widget(Promise.resolve("token"))
    const refs = { widget: { current: null }, pending: { current: null } }
    const outcome = run(registry, refs)
    await settle()
    expect(instance.execute).not.toHaveBeenCalled()

    Object.assign(refs.widget, { current: instance })
    registry.set(adjustClockAtom, 100)
    expect(await outcome).toEqual(Exit.succeed("token"))
    expect(instance.reset).toHaveBeenCalledTimes(1)
    expect(instance.execute).toHaveBeenCalledTimes(1)
    expect(refs.pending.current).toBeNull()
  })

  test("fails when the widget does not render within ten seconds", async () => {
    const registry = testRegistry()
    const outcome = run(registry, { widget: { current: null }, pending: { current: null } })
    await settle()
    registry.set(adjustClockAtom, 9999)
    await settle()
    registry.set(adjustClockAtom, 1)
    expect(failureMessage(await outcome)).toBe(HUMAN_VERIFICATION_ERROR_MESSAGE)
  })

  test("fails and resets the widget when the widget reports an error", async () => {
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
    const outcome = run(registry, refs)
    await settle()
    expect(refs.pending.current).not.toBeNull()

    refs.pending.current?.()
    expect(failureMessage(await outcome)).toBe(HUMAN_VERIFICATION_ERROR_MESSAGE)
    expect(instance.reset).toHaveBeenCalledTimes(2)
    expect(refs.pending.current).toBeNull()
  })

  test("fails with the same message when the response times out", async () => {
    const registry = testRegistry()
    const instance = widget(Promise.reject(new Error("timeout")))
    const outcome = run(registry, {
      widget: { current: instance as unknown as TurnstileInstance },
      pending: { current: null },
    })
    expect(failureMessage(await outcome)).toBe(HUMAN_VERIFICATION_ERROR_MESSAGE)
    expect(instance.reset).toHaveBeenCalledTimes(2)
  })
})
