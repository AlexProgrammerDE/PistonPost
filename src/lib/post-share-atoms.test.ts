import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"

import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { toast } from "sonner"

import { appRuntime } from "@/lib/atom-runtime"
import { copyPostLinkAtom, copyShareLinksAtom } from "@/lib/post-share-atoms"

const toastError = spyOn(toast, "error")
const toastSuccess = spyOn(toast, "success")
const originalNavigator = globalThis.navigator

let writeText = mock((_value: string) => Promise.resolve())

function settle() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

function testRegistry() {
  return AtomRegistry.make({
    initialValues: [[appRuntime.layer, Layer.merge(FetchHttpClient.layer, TestClock.layer())]],
  })
}

const adjustClockAtom = appRuntime.fn((millis: number) => TestClock.adjust(millis))

async function advance(registry: AtomRegistry.AtomRegistry, millis: number) {
  registry.set(adjustClockAtom, millis)
  await settle()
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

  test("confirms a copied link for two seconds", async () => {
    const registry = testRegistry()
    registry.mount(adjustClockAtom)
    registry.mount(copyPostLinkAtom("button-1"))
    registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
    // Browsers only allow clipboard writes during the press.
    expect(writeText).toHaveBeenCalledWith("https://pistonpost.test/post/1")
    await settle()
    expect(copied(registry, "button-1")).toBe(true)

    await advance(registry, 1999)
    expect(copied(registry, "button-1")).toBe(true)
    await advance(registry, 1)
    expect(copied(registry, "button-1")).toBe(false)
  })

  test("restarts the confirmation when the link is copied again", async () => {
    const registry = testRegistry()
    registry.mount(adjustClockAtom)
    registry.mount(copyPostLinkAtom("button-1"))
    registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
    await settle()
    await advance(registry, 1500)
    registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
    await settle()
    await advance(registry, 1500)
    expect(copied(registry, "button-1")).toBe(true)
    await advance(registry, 500)
    expect(copied(registry, "button-1")).toBe(false)
  })

  test("reports a failed copy without a confirmation", async () => {
    writeText = mock((_value: string) => Promise.reject(new Error("denied")))
    const registry = testRegistry()
    registry.mount(copyPostLinkAtom("button-1"))
    registry.set(copyPostLinkAtom("button-1"), "https://pistonpost.test/post/1")
    await settle()
    expect(copied(registry, "button-1")).toBe(false)
    expect(toastError).toHaveBeenCalledWith("The link could not be copied.")
  })

  test("confirms menu copies with their own messages", async () => {
    const registry = testRegistry()
    registry.mount(copyShareLinksAtom)
    registry.set(copyShareLinksAtom, {
      value: "one\ntwo",
      successMessage: "2 image links copied.",
      failureMessage: "The image links could not be copied.",
    })
    expect(writeText).toHaveBeenCalledWith("one\ntwo")
    await settle()
    expect(toastSuccess).toHaveBeenCalledWith("2 image links copied.")

    writeText = mock((_value: string) => Promise.reject(new Error("denied")))
    registry.set(copyShareLinksAtom, {
      value: "one\ntwo",
      successMessage: "2 image links copied.",
      failureMessage: "The image links could not be copied.",
    })
    await settle()
    expect(toastError).toHaveBeenCalledWith("The image links could not be copied.")
  })
})
