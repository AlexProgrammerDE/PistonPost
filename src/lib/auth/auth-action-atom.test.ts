import { expect, test } from "bun:test"

import { Effect, Exit, Option } from "effect"
import { AtomRegistry } from "effect/reactivity"

import {
  authActionAtom,
  authCall,
  type AuthCallError,
  authPromiseActionAtom,
} from "./auth-action-atom"

// The same steps as useAtomSet(atom, { mode: "promise" }).
function runPromise(
  registry: AtomRegistry.AtomRegistry,
  atom: ReturnType<typeof authPromiseActionAtom>,
  action: Effect.Effect<unknown, AuthCallError>,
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
  const formAtom = authPromiseActionAtom("form")
  const unmountPromise = registry.mount(formAtom)
  try {
    let inner: Promise<Exit.Exit<void, unknown>> | undefined
    // AuthFormRoot starts the submit. TanStack Form awaits async validators and then calls onSubmit,
    // which waits for its own action. The submit waits for onSubmit in turn.
    registry.set(
      authActionAtom,
      authCall(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        inner = runPromise(registry, formAtom, Effect.void)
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

test("settles two forms that submit at the same time on their own outcomes", async () => {
  const registry = AtomRegistry.make()
  const failingAtom = authPromiseActionAtom("failing form")
  const succeedingAtom = authPromiseActionAtom("succeeding form")
  const unmountFailing = registry.mount(failingAtom)
  const unmountSucceeding = registry.mount(succeedingAtom)
  try {
    const rejection = new Error("Invalid password")
    let finishSuccess: (() => void) | undefined
    const succeeding = runPromise(
      registry,
      succeedingAtom,
      authCall(
        () =>
          new Promise<void>((resolve) => {
            finishSuccess = resolve
          }),
      ),
    )
    const failing = runPromise(
      registry,
      failingAtom,
      authCall(() => Promise.reject(rejection)),
    )

    // The failure settles while the other form is still waiting for its server.
    const failed = await settleWithin(failing, 200)
    expect(failed !== "timed out" && Exit.isFailure(failed)).toBe(true)
    if (failed !== "timed out" && Exit.isFailure(failed)) {
      expect(Exit.findErrorOption(failed)).toEqual(Option.some(rejection))
    }
    expect(await settleWithin(succeeding, 20)).toBe("timed out")

    finishSuccess?.()
    const succeeded = await settleWithin(succeeding, 200)
    expect(succeeded !== "timed out" && Exit.isSuccess(succeeded)).toBe(true)
  } finally {
    unmountSucceeding()
    unmountFailing()
    registry.dispose()
  }
})
