import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn } from "bun:test"

import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { toast } from "sonner"

import { appRuntime } from "@/lib/atom-runtime"
import { copyPostLinkAtom, copyShareLinksAtom } from "@/lib/post-share-atoms"
import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"
import { settle } from "@/tests/test-time"

const toastError = spyOn(toast, "error")
const toastSuccess = spyOn(toast, "success")
const originalNavigator = globalThis.navigator

let writeText = mock((_value: string) => Promise.resolve())

function testRegistry() {
  return AtomRegistry.make({
    initialValues: [[appRuntime.layer, Layer.merge(FetchHttpClient.layer, TestClock.layer())]],
  })
}

const adjustClockAtom = appRuntime.fn((millis: number) => TestClock.adjust(millis))

function advance(registry: AtomRegistry.AtomRegistry, millis: number) {
  return Effect.sync(() => {
    registry.set(adjustClockAtom, millis)
  }).pipe(Effect.andThen(settle))
}

function copied(registry: AtomRegistry.AtomRegistry, button: string) {
  const result = registry.get(copyPostLinkAtom(button))
  return AsyncResult.isSuccess(result) && result.value
}

describe("post share atoms", () => {
  beforeEach(() => {
    writeText = mock((_value: string) => Promise.resolve())
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: (value: string) => writeText(value) } },
    })
    toastError.mockReset()
    toastError.mockReturnValue("")
    toastSuccess.mockReset()
    toastSuccess.mockReturnValue("")
  })

  afterEach(() => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: originalNavigator })
  })

  afterAll(() => {
    toastError.mockRestore()
    toastSuccess.mockRestore()
  })

  effectTest("confirms a copied link for two seconds", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      registry.mount(adjustClockAtom)
      registry.mount(copyPostLinkAtom("button-1"))
      registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
      // Browsers only allow clipboard writes during the press.
      expect(writeText).toHaveBeenCalledWith("https://pistonpost.test/post/1")
      yield* settle
      expect(copied(registry, "button-1")).toBe(true)

      yield* advance(registry, 1999)
      expect(copied(registry, "button-1")).toBe(true)
      yield* advance(registry, 1)
      expect(copied(registry, "button-1")).toBe(false)
    }),
  )

  effectTest("restarts the confirmation when the link is copied again", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      registry.mount(adjustClockAtom)
      registry.mount(copyPostLinkAtom("button-1"))
      registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
      yield* settle
      yield* advance(registry, 1500)
      registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
      yield* settle
      yield* advance(registry, 1500)
      expect(copied(registry, "button-1")).toBe(true)
      yield* advance(registry, 500)
      expect(copied(registry, "button-1")).toBe(false)
    }),
  )

  effectTest("reports a failed copy without a confirmation", () =>
    Effect.gen(function* () {
      writeText = mock((_value: string) => failedRequest(new Error("denied")))
      const registry = testRegistry()
      registry.mount(copyPostLinkAtom("button-1"))
      registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
      yield* settle
      expect(copied(registry, "button-1")).toBe(false)
      expect(toastError).toHaveBeenCalledWith("The link could not be copied.")
    }),
  )

  effectTest("confirms menu copies with their own messages", () =>
    Effect.gen(function* () {
      const registry = testRegistry()
      registry.mount(copyShareLinksAtom)
      registry.set(copyShareLinksAtom, {
        value: "one\ntwo",
        successMessage: "2 image links copied.",
        failureMessage: "The image links could not be copied.",
      })
      expect(writeText).toHaveBeenCalledWith("one\ntwo")
      yield* settle
      expect(toastSuccess).toHaveBeenCalledWith("2 image links copied.")

      writeText = mock((_value: string) => failedRequest(new Error("denied")))
      registry.set(copyShareLinksAtom, {
        value: "one\ntwo",
        successMessage: "2 image links copied.",
        failureMessage: "The image links could not be copied.",
      })
      yield* settle
      expect(toastError).toHaveBeenCalledWith("The image links could not be copied.")
    }),
  )
})
