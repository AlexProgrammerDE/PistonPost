import { afterAll, afterEach, beforeEach, describe, expect, spyOn } from "bun:test"

import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Atom, AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"

import { appRuntime } from "@/lib/atom-runtime"
import { postImpressionTrackingAtom } from "@/lib/post-impression-atoms"
import * as posts from "@/server/posts"
import { effectTest } from "@/tests/effect-test"
import { settle } from "@/tests/test-time"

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

const adjustClockAtom = appRuntime.fn((millis: number) => TestClock.adjust(millis))

function advance(registry: AtomRegistry.AtomRegistry, millis: number) {
  return Effect.sync(() => {
    registry.set(adjustClockAtom, millis)
  }).pipe(Effect.andThen(settle))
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

const startTracking = Effect.fn(function* (instance: string, target: FakeElement) {
  const registry = AtomRegistry.make({
    initialValues: [[appRuntime.layer, Layer.merge(FetchHttpClient.layer, TestClock.layer())]],
  })
  const atom = postImpressionTrackingAtom(instance)
  registry.mount(adjustClockAtom)
  registry.mount(atom)
  registry.set(atom, {
    root: { querySelectorAll: () => [target] },
    surface: "timeline",
    lastViewedAt: new Map(),
  })
  yield* settle
  const stop = () => {
    registry.set(atom, Atom.Interrupt)
  }
  return { registry, stop }
})

describe("post impression tracking", () => {
  beforeEach(() => {
    trackPostViews.mockReset()
    trackPostViews.mockResolvedValue({ views: [] })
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

  effectTest("records a post that stays visible for the exposure window", () =>
    Effect.gen(function* () {
      const target = new FakeElement("post-1")
      const { registry, stop } = yield* startTracking("visible", target)
      intersect(target, 300)
      yield* settle

      yield* advance(registry, 500)
      // The exposure starts a short batch window before the view is sent.
      yield* advance(registry, 149)
      expect(trackPostViews).not.toHaveBeenCalled()

      yield* advance(registry, 1)
      expect(trackPostViews).toHaveBeenCalledWith({
        data: { postIds: ["post-1"], surface: "timeline" },
      })
      stop()
    }),
  )

  effectTest("keeps recording later impressions after a failed batch", () =>
    Effect.gen(function* () {
      trackPostViews.mockRejectedValueOnce(new Error("offline"))
      const target = new FakeElement("post-offline")
      const { registry, stop } = yield* startTracking("offline", target)
      for (const id of ["post-offline", "post-recovered"]) {
        target.dataset["postViewId"] = id
        intersect(target, 300)
        yield* settle
        yield* advance(registry, 500)
        yield* advance(registry, 150)
      }
      expect(trackPostViews).toHaveBeenCalledTimes(2)
      expect(trackPostViews).toHaveBeenLastCalledWith({
        data: { postIds: ["post-recovered"], surface: "timeline" },
      })
      stop()
    }),
  )

  effectTest("skips a post that leaves before the exposure window ends", () =>
    Effect.gen(function* () {
      const target = new FakeElement("post-2")
      const { registry, stop } = yield* startTracking("leaves", target)
      intersect(target, 300)
      yield* settle
      yield* advance(registry, 400)
      intersect(target, 0)
      yield* settle

      yield* advance(registry, 1000)
      stop()
      yield* settle
      expect(trackPostViews).not.toHaveBeenCalled()
    }),
  )

  effectTest("processes consecutive observer callbacks in delivery order", () =>
    Effect.gen(function* () {
      const target = new FakeElement("post-fast")
      const { registry, stop } = yield* startTracking("fast", target)
      intersect(target, 300)
      intersect(target, 0)
      yield* settle
      yield* advance(registry, 500)
      yield* advance(registry, 150)
      stop()
      yield* settle
      expect(trackPostViews).not.toHaveBeenCalled()
    }),
  )

  effectTest("sends the pending batch when tracking stops", () =>
    Effect.gen(function* () {
      const target = new FakeElement("post-3")
      const { registry, stop } = yield* startTracking("stops", target)
      intersect(target, 300)
      yield* settle
      yield* advance(registry, 500)

      stop()
      yield* settle
      expect(trackPostViews).toHaveBeenCalledWith({
        data: { postIds: ["post-3"], surface: "timeline" },
      })
    }),
  )
})
