import { expect } from "bun:test"

import { Clock, Effect } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"

import { effectTest } from "@/tests/effect-test"

import { nowAtom } from "./clock-atom"

effectTest("has no time until mounted, then reads the clock", () =>
  Effect.gen(function* () {
    const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (atoms) =>
      Effect.sync(() => {
        atoms.dispose()
      }),
    )
    const before = yield* Clock.currentTimeMillis
    const unmount = registry.mount(nowAtom)
    const result = registry.get(nowAtom)
    unmount()
    expect(AsyncResult.isSuccess(result)).toBe(true)
    if (AsyncResult.isSuccess(result)) expect(result.value).toBeGreaterThanOrEqual(before)
  }),
)
