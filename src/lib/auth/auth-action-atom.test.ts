import { expect, test } from "bun:test"

import { Effect, Exit } from "effect"
import { AtomRegistry } from "effect/reactivity"

import { authActionAtom, authCall, authPromiseActionAtom } from "./auth-action-atom"

// The same steps as useAtomSet(atom, { mode: "promise" }).
function runPromise(
  registry: AtomRegistry.AtomRegistry,
  atom: typeof authPromiseActionAtom,
  action: Effect.Effect<unknown, never>,
) {
  registry.set(atom, action)
  return Effect.runPromiseExit(AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }))
}

function settleWithin<A>(promise: Promise<A>, ms: number) {
  return Promise.race([
    promise,
    new Promise<"timed out">((resolve) => setTimeout(() => resolve("timed out"), ms)),
  ])
}

test("settles a form action that a submit started after an asynchronous validation", async () => {
  const registry = AtomRegistry.make()
  const unmountAction = registry.mount(authActionAtom)
  const unmountPromise = registry.mount(authPromiseActionAtom)
  try {
    let inner: Promise<Exit.Exit<void, unknown>> | undefined
    // AuthFormRoot starts the submit. TanStack Form awaits async validators and then calls onSubmit,
    // which waits for its own action. The submit waits for onSubmit in turn.
    registry.set(
      authActionAtom,
      authCall(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        inner = runPromise(registry, authPromiseActionAtom, Effect.void)
        return await inner
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 10))

    if (!inner) throw new Error("The submit did not start its form action.")
    const exit = await settleWithin(inner, 200)
    expect(exit !== "timed out" && Exit.isSuccess(exit)).toBe(true)
  } finally {
    unmountPromise()
    unmountAction()
    registry.dispose()
  }
})
