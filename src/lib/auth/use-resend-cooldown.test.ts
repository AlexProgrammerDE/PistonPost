import { expect, onTestFinished, test } from "bun:test"

import { AsyncResult, AtomRegistry } from "effect/reactivity"

import { resendCooldownAtom } from "./use-resend-cooldown"

test("starts a cooldown at the written number of seconds", () => {
  const registry = AtomRegistry.make()
  const atom = resendCooldownAtom("start")
  onTestFinished(() => {
    registry.dispose()
  })
  const unmount = registry.mount(atom)
  expect(AsyncResult.isInitial(registry.get(atom))).toBe(true)
  registry.set(atom, 60)
  expect(AsyncResult.getOrElse(registry.get(atom), () => -1)).toBe(60)
  // A new write replaces the running countdown.
  registry.set(atom, 0)
  expect(AsyncResult.getOrElse(registry.get(atom), () => -1)).toBe(0)
  unmount()
})
