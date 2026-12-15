import { afterAll, beforeEach, describe, expect, mock, spyOn } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { Effect } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { toast } from "sonner"

import { removePostAtom, savePostAtom, type EditPostValues } from "@/lib/post-edit-atoms"
import { ServerFunctionClientError } from "@/lib/server-function-error"
import * as composer from "@/server/composer"
import { effectTest } from "@/tests/effect-test"
import { settle, utcDate } from "@/tests/test-time"

const updatePost = spyOn(composer, "updatePost")
const deletePost = spyOn(composer, "deletePost")
const toastError = spyOn(toast, "error")
const toastSuccess = spyOn(toast, "success")

const post: Awaited<ReturnType<typeof composer.getOwnedPostForEditing>> = {
  id: "post-1",
  authorId: "user-1",
  version: 3,
  type: "text",
  status: "published",
  title: "Hello",
  textContent: "Text",
  tags: ["cats"],
  visibility: "public",
  images: [],
  createdAt: utcDate("2026-01-01T00:00:00.000Z"),
  updatedAt: utcDate("2026-01-01T00:00:00.000Z"),
  publishedAt: utcDate("2026-01-01T00:00:00.000Z"),
  deletedAt: null,
  moderationReason: null,
}

const values: EditPostValues = {
  title: "Hello again",
  textContent: "More text",
  tags: ["cats"],
  visibility: "public",
  images: [],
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

  effectTest("waits for images that are still being cleaned", () =>
    Effect.gen(function* () {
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
      yield* settle
      expect(current.setError.mock.calls).toEqual([
        [null],
        ["Wait for the images to finish cleaning."],
      ])
      expect(updatePost).not.toHaveBeenCalled()
    }),
  )

  effectTest("shows the server message and clears the upload progress when a save fails", () =>
    Effect.gen(function* () {
      updatePost.mockRejectedValue(
        ServerFunctionClientError.fromDetails({ code: "CONFLICT", message: "This post changed." }),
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
      yield* settle
      expect(current.setError).toHaveBeenLastCalledWith("This post changed.")
      expect(setUploadProgress).toHaveBeenLastCalledWith(null)
      expect(current.allowNavigation).not.toHaveBeenCalled()
      expect(openPost).not.toHaveBeenCalled()
    }),
  )

  effectTest("opens the post after a save", () =>
    Effect.gen(function* () {
      updatePost.mockResolvedValue({ id: "post-1", version: 4 })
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
      yield* settle
      expect(current.allowNavigation).toHaveBeenCalledTimes(1)
      expect(toastSuccess).toHaveBeenCalledWith("Post updated")
      expect(openPost).toHaveBeenCalledTimes(1)
      expect(current.setError.mock.calls).toEqual([[null]])
    }),
  )

  effectTest("reports a failed delete and enables the page again", () =>
    Effect.gen(function* () {
      deletePost.mockRejectedValue(new Error("offline"))
      const registry = AtomRegistry.make()
      const current = page()
      const setDeleting = mock((_deleting: boolean) => undefined)
      registry.set(removePostAtom, { ...current, setDeleting, openHome: () => Promise.resolve() })
      yield* settle
      expect(setDeleting.mock.calls).toEqual([[true], [false]])
      expect(toastError).toHaveBeenCalledWith("The post could not be deleted. Try again.")
      expect(current.setError).toHaveBeenLastCalledWith("The post could not be deleted. Try again.")
      expect(current.allowNavigation).not.toHaveBeenCalled()
    }),
  )
})
