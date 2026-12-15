import { afterEach, beforeEach, describe, expect, mock } from "bun:test"
import assert from "node:assert/strict"

import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"

import { appRuntime } from "@/lib/atom-runtime"
import { xEmbedAtom } from "@/lib/x-embed-atom"
import { effectTest } from "@/tests/effect-test"
import { settle } from "@/tests/test-time"

const adjustClockAtom = appRuntime.fn((millis: number) => TestClock.adjust(millis))

/** A script element that counts its listeners, so tests can see what an embed leaves behind. */
class FakeScript extends EventTarget {
  async = false
  src = ""
  readonly dataset: Record<string, string> = {}
  listeners = 0
  private readonly page: FakePage

  constructor(page: FakePage) {
    super()
    this.page = page
  }

  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    this.listeners += 1
    super.addEventListener(...args)
  }

  override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>) {
    this.listeners -= 1
    super.removeEventListener(...args)
  }

  remove() {
    this.page.scripts = this.page.scripts.filter((script) => script !== this)
  }
}

/** The part of `document` that the X script loader uses. */
class FakePage {
  scripts: FakeScript[] = []
  readonly head = {
    appendChild: (script: FakeScript) => {
      this.scripts.push(script)
      return script
    },
  }

  createElement() {
    return new FakeScript(this)
  }

  querySelector() {
    return this.scripts.find((script) => "pistonpostX" in script.dataset) ?? null
  }

  get script() {
    const [script] = this.scripts
    assert.ok(script, "Expected the X script on the page.")
    return script
  }
}

let page: FakePage
const globals = globalThis as { document?: unknown; twttr?: unknown }

beforeEach(() => {
  page = new FakePage()
  globals.document = page
})

afterEach(() => {
  delete globals.document
  delete globals.twttr
})

function setUpWidgets() {
  const load = mock((_element?: unknown) => undefined)
  globals.twttr = { widgets: { load } }
  return load
}

function testRegistry() {
  const registry = AtomRegistry.make({
    initialValues: [[appRuntime.layer, Layer.merge(FetchHttpClient.layer, TestClock.layer())]],
  })
  registry.mount(adjustClockAtom)
  return registry
}

/** Mounts an embed the way `XEmbed` does and gives its container, failure callback and unmount. */
function embed(registry: AtomRegistry.AtomRegistry) {
  const unmount = registry.mount(xEmbedAtom)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Bun tests have no DOM to make an element, and the atom only passes the container on to the fake `twttr.widgets.load`.
  const container = {} as HTMLElement
  const onFailure = mock(() => undefined)
  registry.set(xEmbedAtom, { container, onFailure })
  return { container, onFailure, unmount }
}

describe("X embed atom", () => {
  effectTest("renders every waiting embed once the shared script is ready", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const first = embed(registry)
      const second = embed(registry)
      yield* settle
      expect(page.scripts).toHaveLength(1)
      expect(page.script.src).toBe("https://platform.x.com/widgets.js")

      const load = setUpWidgets()
      page.script.dispatchEvent(new Event("load"))
      yield* settle
      expect(load.mock.calls).toEqual([[first.container], [second.container]])
      expect(first.onFailure).not.toHaveBeenCalled()
      expect(second.onFailure).not.toHaveBeenCalled()

      const later = embed(registry)
      yield* settle
      expect(load).toHaveBeenLastCalledWith(later.container)
      expect(page.scripts).toHaveLength(1)
    }),
  )

  effectTest("falls back when the script fails, and the next embed adds it again", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const first = embed(registry)
      yield* settle
      const failed = page.script
      failed.dispatchEvent(new Event("error"))
      yield* settle
      expect(first.onFailure).toHaveBeenCalledTimes(1)
      expect(page.scripts).toHaveLength(0)

      const retry = embed(registry)
      yield* settle
      expect(page.script).not.toBe(failed)
      const load = setUpWidgets()
      page.script.dispatchEvent(new Event("load"))
      yield* settle
      expect(load).toHaveBeenCalledWith(retry.container)
      expect(retry.onFailure).not.toHaveBeenCalled()
    }),
  )

  effectTest("falls back when the script loads without its widgets, also for later embeds", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const first = embed(registry)
      yield* settle
      page.script.dispatchEvent(new Event("load"))
      yield* settle
      expect(first.onFailure).toHaveBeenCalledTimes(1)

      // The script will not load again, so this embed must not wait for it.
      const later = embed(registry)
      yield* settle
      expect(later.onFailure).toHaveBeenCalledTimes(1)
      expect(page.scripts).toHaveLength(1)
    }),
  )

  effectTest("falls back when the script takes longer than ten seconds", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const slow = embed(registry)
      yield* settle
      registry.set(adjustClockAtom, 9999)
      yield* settle
      expect(slow.onFailure).not.toHaveBeenCalled()

      registry.set(adjustClockAtom, 1)
      yield* settle
      expect(slow.onFailure).toHaveBeenCalledTimes(1)
      // Only the script's own state listeners stay.
      expect(page.script.listeners).toBe(2)
    }),
  )

  effectTest("stops listening when the embed unmounts before the script loads", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      const unmounted = embed(registry)
      yield* settle
      expect(page.script.listeners).toBe(4)

      unmounted.unmount()
      yield* settle
      expect(page.script.listeners).toBe(2)

      const load = setUpWidgets()
      page.script.dispatchEvent(new Event("load"))
      yield* settle
      expect(load).not.toHaveBeenCalled()
      expect(unmounted.onFailure).not.toHaveBeenCalled()

      const later = embed(registry)
      yield* settle
      expect(load).toHaveBeenCalledWith(later.container)
    }),
  )
})
