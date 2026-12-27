import { afterAll, beforeEach, describe, expect, mock, spyOn } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { Effect, Exit } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { toast } from "sonner"

import * as analytics from "@/lib/integrations/posthog-client"
import {
  defaultComposerValues,
  importSharedContentAtom,
  publishPostAtom,
  selectComposerFilesAtom,
  type ComposerMedia,
  type ComposerPage,
} from "@/lib/post-composer-atoms"
import { HUMAN_VERIFICATION_ERROR_MESSAGE } from "@/lib/turnstile"
import * as imageFileNormalization from "@/lib/uploads/image-file-normalization"
import * as imagePreparation from "@/lib/uploads/image-preparation"
import * as imageUploadClient from "@/lib/uploads/image-upload-client"
import {
  createUploadItem,
  mediaUploadReducer,
  type UploadAction,
  type UploadItem,
} from "@/lib/uploads/media-upload-state"
import * as composer from "@/server/composer"
import { effectTest } from "@/tests/effect-test"
import { settle } from "@/tests/test-time"

const capture = spyOn(analytics, "captureAnalyticsEventEffect")
const createPostDraft = spyOn(composer, "createPostDraft")
const createImageUploadIntents = spyOn(composer, "createImageUploadIntents")
const publishPost = spyOn(composer, "publishPost")
const uploadImage = spyOn(imageUploadClient, "uploadImage")
const prepareImageForUpload = spyOn(imagePreparation, "prepareImageForUpload")
const toastError = spyOn(toast, "error")
const toastSuccess = spyOn(toast, "success")

function testMedia(initial: UploadItem[] = []) {
  let uploads = initial
  const media: ComposerMedia = {
    uploads: () => uploads,
    dispatch: (action: UploadAction) => {
      uploads = mediaUploadReducer(uploads, action)
    },
    generation: { current: 0 },
    setPreparingImageCount: mock((_update: (count: number) => number) => undefined),
    setIsInspectingVideo: mock((_inspecting: boolean) => undefined),
  }
  return media
}

function testPage(media: ComposerMedia, solveChallenge = () => Promise.resolve("token")) {
  return {
    media,
    queryClient: new QueryClient(),
    setSubmitError: mock((_error: string | null) => undefined),
    setMediaIds: mock((_ids: string[]) => undefined),
    setMediaId: mock((_id: string) => undefined),
    trackUpload: mock((_clientId: string) => new AbortController().signal),
    untrackUpload: mock((_clientId: string) => undefined),
    solveChallenge: mock(solveChallenge),
    resetChallenge: mock(() => undefined),
    clearForm: mock(() => undefined),
    openPost: mock((_postId: string) => Promise.resolve()),
  } satisfies ComposerPage
}

const imageValues = {
  ...defaultComposerValues,
  type: "images" as const,
  title: "Cats",
  tags: ["cats"],
}

function imageItem() {
  return createUploadItem(new File(["cat"], "cat.png", { type: "image/png" }), "image")
}

describe("post composer atoms", () => {
  beforeEach(() => {
    for (const spy of [
      createPostDraft,
      createImageUploadIntents,
      publishPost,
      uploadImage,
      prepareImageForUpload,
    ]) {
      spy.mockReset()
    }
    capture.mockClear()
    capture.mockReturnValue(Effect.void)
    toastError.mockReset()
    toastError.mockReturnValue("")
    toastSuccess.mockReset()
    toastSuccess.mockReturnValue("")
    createPostDraft.mockResolvedValue({ id: "post-1", version: 1 })
  })

  afterAll(() => {
    for (const spy of [
      createPostDraft,
      createImageUploadIntents,
      publishPost,
      uploadImage,
      prepareImageForUpload,
      capture,
      toastError,
      toastSuccess,
    ]) {
      spy.mockRestore()
    }
  })

  effectTest("marks a failed image upload and stops before posting", () =>
    Effect.gen(function* () {
      const item = yield* imageItem()
      const media = testMedia([item])
      const page = testPage(media)
      createImageUploadIntents.mockResolvedValue([
        { assetId: "asset-1", uploadUrl: "https://upload.test/1", expiresInSeconds: 600 },
      ])
      uploadImage.mockReturnValue(
        Effect.fail(imageUploadClient.UploadClientError.make({ message: "The upload failed." })),
      )

      const registry = AtomRegistry.make()
      registry.mount(publishPostAtom)
      registry.set(publishPostAtom, {
        page,
        values: imageValues,
        preparingImageCount: 0,
        isInspectingVideo: false,
      })
      yield* settle

      expect(capture.mock.calls).toEqual([
        ["post_submission_failed", { stage: "publish", reason: "upload" }],
      ])
      expect(page.setMediaIds).toHaveBeenCalledWith(["asset-1"])
      expect(media.uploads()[0]).toMatchObject({ status: "failed", error: "The upload failed." })
      expect(page.untrackUpload).toHaveBeenCalledWith(item.clientId)
      expect(page.setSubmitError.mock.calls).toEqual([[null], ["The upload failed."]])
      expect(page.resetChallenge).toHaveBeenCalledTimes(1)
      expect(publishPost).not.toHaveBeenCalled()
      expect(page.clearForm).not.toHaveBeenCalled()
    }),
  )

  effectTest("asks for verification when the challenge gives no token", () =>
    Effect.gen(function* () {
      const page = testPage(testMedia(), () => Promise.resolve(""))
      const registry = AtomRegistry.make()
      registry.mount(publishPostAtom)
      registry.set(publishPostAtom, {
        page,
        values: { ...defaultComposerValues, title: "Hello", textContent: "Text", tags: ["cats"] },
        preparingImageCount: 0,
        isInspectingVideo: false,
      })
      yield* settle

      expect(capture.mock.calls).toEqual([
        ["post_submission_failed", { stage: "publish", reason: "verification" }],
      ])
      expect(page.setSubmitError).toHaveBeenLastCalledWith(HUMAN_VERIFICATION_ERROR_MESSAGE)
      expect(createPostDraft).not.toHaveBeenCalled()
      expect(page.resetChallenge).toHaveBeenCalledTimes(1)
    }),
  )

  effectTest("does not report a saved post as failed when navigation fails", () =>
    Effect.gen(function* () {
      const page = testPage(testMedia())
      page.openPost.mockRejectedValue(new Error("Cannot open the page"))
      publishPost.mockResolvedValue({ id: "post-1", version: 2 })
      const registry = AtomRegistry.make()
      registry.mount(publishPostAtom)
      registry.set(publishPostAtom, {
        page,
        values: { ...defaultComposerValues, title: "Hello", textContent: "Text", tags: ["cats"] },
        preparingImageCount: 0,
        isInspectingVideo: false,
      })
      yield* settle

      expect(page.openPost).toHaveBeenCalledWith("post-1")
      expect(capture.mock.calls.map(([name]) => name)).toEqual(["post_created"])
      expect(page.clearForm).toHaveBeenCalledTimes(1)
    }),
  )

  effectTest("waits for images that are still being cleaned", () =>
    Effect.gen(function* () {
      const page = testPage(testMedia([yield* imageItem()]))
      const registry = AtomRegistry.make()
      registry.mount(publishPostAtom)
      registry.set(publishPostAtom, {
        page,
        values: imageValues,
        preparingImageCount: 1,
        isInspectingVideo: false,
      })
      yield* settle

      expect(page.setSubmitError).toHaveBeenLastCalledWith("Images are still being cleaned.")
      expect(page.solveChallenge).not.toHaveBeenCalled()
    }),
  )

  effectTest("drops prepared images when a newer selection replaced them", () =>
    Effect.gen(function* () {
      const setPreparingImageCount = mock((_update: (count: number) => number) => undefined)
      const media = { ...testMedia(), setPreparingImageCount }
      const file = new File(["cat"], "cat.png", { type: "image/png" })
      prepareImageForUpload.mockImplementation(() => {
        // The author clears the post while the image is being cleaned.
        media.generation.current += 1
        return Effect.succeed({ file, metadata: { filename: "cat.png", mimeType: "image/png" } })
      })
      const registry = AtomRegistry.make()
      registry.mount(selectComposerFilesAtom)
      registry.set(selectComposerFilesAtom, { media, files: [file], type: "images" })
      yield* settle

      expect(media.uploads()).toEqual([])
      const updates = setPreparingImageCount.mock.calls.map(([update]) => update(1))
      expect(updates).toEqual([2, 0])
    }),
  )

  effectTest("keeps a share on the device when its images could not be prepared", () =>
    Effect.gen(function* () {
      prepareImageForUpload.mockReturnValue(
        Effect.fail(imageFileNormalization.ImageReadError.make({ cause: "broken" })),
      )
      const media = testMedia()
      const startFrom = mock(() => undefined)
      const registry = AtomRegistry.make()
      registry.mount(importSharedContentAtom)
      registry.set(importSharedContentAtom, {
        media,
        content: {
          title: "Shared",
          text: "",
          url: "",
          files: [new File(["cat"], "cat.png", { type: "image/png" })],
        },
        busy: false,
        startFrom,
      })
      const exit = yield* Effect.exit(
        AtomRegistry.getResult(registry, importSharedContentAtom, { suspendOnWaiting: true }),
      )

      expect(Exit.isFailure(exit)).toBe(true)
      expect(startFrom).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith("Couldn’t prepare cat.png", {
        description: "This image could not be cleaned safely. Try exporting it again.",
      })
    }),
  )

  effectTest("refuses shared content while other work runs", () =>
    Effect.gen(function* () {
      const startFrom = mock(() => undefined)
      const registry = AtomRegistry.make()
      registry.mount(importSharedContentAtom)
      registry.set(importSharedContentAtom, {
        media: testMedia(),
        content: { title: "Shared", text: "", url: "", files: [] },
        busy: true,
        startFrom,
      })
      const exit = yield* Effect.exit(
        AtomRegistry.getResult(registry, importSharedContentAtom, { suspendOnWaiting: true }),
      )

      expect(Exit.isFailure(exit)).toBe(true)
      expect(startFrom).not.toHaveBeenCalled()
    }),
  )
})
