import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"

import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Atom, AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"

import { appRuntime } from "@/lib/atom-runtime"
import { postImpressionTrackingAtom } from "@/lib/post-impression-atoms"
import * as posts from "@/server/posts"

const trackPostViews = spyOn(posts, "trackPostViews")
const globals = globalThis as Record<string, unknown>
const originals = {
  document: globals["document"],
  HTMLElement: globals["HTMLElement"],
  IntersectionObserver: globals["IntersectionObserver"],
}

class FakeElement {
  readonly dataset: Record<string, string>
  constructor(postId: string) {
    this.dataset = { postViewId: postId }
  }
}

let observerCallback: ((entries: readonly unknown[]) => void) | undefined

class FakeIntersectionObserver {
  constructor(callback: (entries: readonly unknown[]) => void) {
    observerCallback = callback
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

function settle() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

const adjustClockAtom = appRuntime.fn((millis: number) => TestClock.adjust(millis))

async function advance(registry: AtomRegistry.AtomRegistry, millis: number) {
  registry.set(adjustClockAtom, millis)
  await settle()
}

function intersect(target: FakeElement, visibleHeight: number) {
  observerCallback?.([
    {
      target,
      isIntersecting: visibleHeight > 0,
      intersectionRect: { height: visibleHeight },
      boundingClientRect: { height: 400 },
    },
  ])
}

async function startTracking(instance: string, target: FakeElement) {
  const registry = AtomRegistry.make({
    initialValues: [[appRuntime.layer, Layer.merge(FetchHttpClient.layer, TestClock.layer())]],
  })
  const atom = postImpressionTrackingAtom(instance)
  registry.mount(adjustClockAtom)
  registry.mount(atom)
  const root = { querySelectorAll: () => [target] }
  registry.set(atom, {
    // The program only queries post targets under the root.
    root: root as unknown as HTMLDivElement,
    surface: "timeline",
    lastViewedAt: new Map(),
  })
  await settle()
  const stop = () => {
    registry.set(atom, Atom.Interrupt)
  }
  return { registry, stop }
}

describe("post impression tracking", () => {
  beforeEach(() => {
    trackPostViews.mockReset()
    trackPostViews.mockResolvedValue(undefined as never)
    globals["document"] = {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
    }
    globals["HTMLElement"] = FakeElement
    globals["IntersectionObserver"] = FakeIntersectionObserver
  })

  afterEach(() => {
    Object.assign(globals, originals)
    observerCallback = undefined
  })

  afterAll(() => {
    trackPostViews.mockRestore()
  })

  test("records a post that stays visible for the exposure window", async () => {
    const target = new FakeElement("post-1")
    const { registry, stop } = await startTracking("visible", target)
    intersect(target, 300)
    await settle()

    await advance(registry, 500)
    // The exposure starts a short batch window before the view is sent.
    await advance(registry, 149)
    expect(trackPostViews).not.toHaveBeenCalled()

    await advance(registry, 1)
    expect(trackPostViews).toHaveBeenCalledWith({
      data: { postIds: ["post-1"], surface: "timeline" },
    })
    stop()
  })

  test("skips a post that leaves before the exposure window ends", async () => {
    const target = new FakeElement("post-2")
    const { registry, stop } = await startTracking("leaves", target)
    intersect(target, 300)
    await settle()
    await advance(registry, 400)
    intersect(target, 0)
    await settle()

    await advance(registry, 1000)
    stop()
    await settle()
    expect(trackPostViews).not.toHaveBeenCalled()
  })

  test("sends the pending batch when tracking stops", async () => {
    const target = new FakeElement("post-3")
    const { registry, stop } = await startTracking("stops", target)
    intersect(target, 300)
    await settle()
    await advance(registry, 500)

    stop()
    await settle()
    expect(trackPostViews).toHaveBeenCalledWith({
      data: { postIds: ["post-3"], surface: "timeline" },
    })
  })
})
