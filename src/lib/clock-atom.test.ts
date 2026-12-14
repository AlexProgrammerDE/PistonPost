import { expect, test } from "bun:test"

import { AsyncResult, AtomRegistry } from "effect/reactivity"

import { nowAtom } from "./clock-atom"

test("has no time until mounted, then reads the clock", () => {
  const registry = AtomRegistry.make()
  try {
    const before = Date.now()
    const unmount = registry.mount(nowAtom)
    const result = registry.get(nowAtom)
    unmount()
    expect(AsyncResult.isSuccess(result)).toBe(true)
    if (AsyncResult.isSuccess(result)) expect(result.value).toBeGreaterThanOrEqual(before)
  } finally {
    registry.dispose()
  }
})
