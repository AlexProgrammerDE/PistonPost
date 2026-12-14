import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { AtomRegistry } from "effect/reactivity"
import { toast } from "sonner"

import { removePostAtom, savePostAtom, type EditPostValues } from "@/lib/post-edit-atoms"
import { ServerFunctionClientError } from "@/lib/server-function-error"
import * as composer from "@/server/composer"

const updatePost = spyOn(composer, "updatePost")
const deletePost = spyOn(composer, "deletePost")
const toastError = spyOn(toast, "error")
const toastSuccess = spyOn(toast, "success")

const post = {
  id: "post-1",
  version: 3,
  type: "text",
  title: "Hello",
  textContent: "Text",
  tags: ["cats"],
  visibility: "public",
  images: [],
} as unknown as Awaited<ReturnType<typeof composer.getOwnedPostForEditing>>

const values: EditPostValues = {
  title: "Hello again",
  textContent: "More text",
  tags: ["cats"],
  visibility: "public",
  images: [],
}

function settle() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

function page() {
  return {
    post,
    queryClient: new QueryClient(),
    allowNavigation: mock(() => undefined),
    setError: mock((_error: string | null) => undefined),
  }
}

describe("post edit atoms", () => {
  beforeEach(() => {
    updatePost.mockReset()
    deletePost.mockReset()
    toastError.mockReturnValue("")
    toastSuccess.mockReturnValue("")
  })

  afterAll(() => {
    updatePost.mockRestore()
    deletePost.mockRestore()
    toastError.mockRestore()
    toastSuccess.mockRestore()
  })

  test("waits for images that are still being cleaned", async () => {
    const registry = AtomRegistry.make()
    const current = page()
    registry.set(savePostAtom, {
      ...current,
      values,
      preparingImages: true,
      onImageReady: () => undefined,
      setUploadProgress: () => undefined,
      openPost: () => Promise.resolve(),
    })
    await settle()
    expect(current.setError.mock.calls).toEqual([
      [null],
      ["Wait for the images to finish cleaning."],
    ])
    expect(updatePost).not.toHaveBeenCalled()
  })

  test("shows the server message and clears the upload progress when a save fails", async () => {
    updatePost.mockRejectedValue(
      new ServerFunctionClientError({ code: "CONFLICT", message: "This post changed." }),
    )
    const registry = AtomRegistry.make()
    const current = page()
    const setUploadProgress = mock(() => undefined)
    const openPost = mock(() => Promise.resolve())
    registry.set(savePostAtom, {
      ...current,
      values,
      preparingImages: false,
      onImageReady: () => undefined,
      setUploadProgress,
      openPost,
    })
    await settle()
    expect(current.setError).toHaveBeenLastCalledWith("This post changed.")
    expect(setUploadProgress).toHaveBeenLastCalledWith(null)
    expect(current.allowNavigation).not.toHaveBeenCalled()
    expect(openPost).not.toHaveBeenCalled()
  })

  test("opens the post after a save", async () => {
    updatePost.mockResolvedValue(undefined as never)
    const registry = AtomRegistry.make()
    const current = page()
    const openPost = mock(() => Promise.resolve())
    registry.set(savePostAtom, {
      ...current,
      values,
      preparingImages: false,
      onImageReady: () => undefined,
      setUploadProgress: () => undefined,
      openPost,
    })
    await settle()
    expect(current.allowNavigation).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith("Post updated")
    expect(openPost).toHaveBeenCalledTimes(1)
    expect(current.setError.mock.calls).toEqual([[null]])
  })

  test("reports a failed delete and enables the page again", async () => {
    deletePost.mockRejectedValue(new Error("offline"))
    const registry = AtomRegistry.make()
    const current = page()
    const setDeleting = mock((_deleting: boolean) => undefined)
    registry.set(removePostAtom, { ...current, setDeleting, openHome: () => Promise.resolve() })
    await settle()
    expect(setDeleting.mock.calls).toEqual([[true], [false]])
    expect(toastError).toHaveBeenCalledWith("The post could not be deleted. Try again.")
    expect(current.setError).toHaveBeenLastCalledWith("The post could not be deleted. Try again.")
    expect(current.allowNavigation).not.toHaveBeenCalled()
  })
})
