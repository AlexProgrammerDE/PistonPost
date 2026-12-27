import type { QueryClient } from "@tanstack/react-query"
import { Effect, Schema, SchemaIssue } from "effect"
import { Atom } from "effect/reactivity"
import { toast } from "sonner"

import { MAX_IMAGES_PER_POST, postDraftInputSchema } from "@/domain/validation"
import { appRuntime } from "@/lib/atom-runtime"
import type { SubmissionFailureReason } from "@/lib/integrations/analytics-events"
import { captureAnalyticsEventEffect } from "@/lib/integrations/posthog-client"
import { sharedText, type SharedContent } from "@/lib/pwa/share-intake"
import { ownedMediaStatusQueryOptions } from "@/lib/queries/media"
import { markPostFeedsStale } from "@/lib/queries/posts"
import { userFacingServerMessage } from "@/lib/server-function-error"
import { HUMAN_VERIFICATION_ERROR_MESSAGE } from "@/lib/turnstile"
import { prepareImageForUpload } from "@/lib/uploads/image-preparation"
import {
  IMAGE_UPLOAD_MIME_TYPES,
  createImageUploadBatches,
} from "@/lib/uploads/image-upload-policy"
import {
  createUploadItem,
  releaseUploadPreviews,
  type UploadAction,
  type UploadItem,
} from "@/lib/uploads/media-upload-state"
import {
  cancelOnAbort,
  UploadClientError,
  uploadImage,
  uploadVideo,
} from "@/lib/uploads/upload-client"
import { waitForVideoProcessing } from "@/lib/uploads/video-processing"
import { prepareVideoForUpload } from "@/lib/uploads/video-thumbnail-selection"
import { MAX_VIDEO_UPLOAD_BYTES } from "@/lib/uploads/video-upload-policy"
import { DEFAULT_VIDEO_THUMBNAIL_TIMESTAMP_PCT } from "@/lib/video-thumbnail"
import {
  abortMediaUpload,
  createImageUploadIntents,
  createPostDraft,
  createVideoUploadIntent,
  publishPost,
} from "@/server/composer"

export type ComposerValues = {
  type: "text" | "images" | "video"
  title: string
  textContent: string
  tags: string[]
  visibility: "public" | "unlisted"
  mediaIds: string[]
  mediaId: string | null
}

export const defaultComposerValues: ComposerValues = {
  type: "text",
  title: "",
  textContent: "",
  tags: [],
  visibility: "public",
  mediaIds: [],
  mediaId: null,
}

const imageMimeSchema = Schema.Literals(IMAGE_UPLOAD_MIME_TYPES)

const composerMessages = new Set([
  "Choose at least one image.",
  "Choose a video.",
  "Too many uploads were started at once. Wait a minute and try again.",
  `A new post can contain at most ${MAX_IMAGES_PER_POST.toString()} images.`,
  "The image upload could not be started.",
  "This video is too large to upload right now. Try a video under 200 MB.",
  "The video upload could not be started. Try again.",
  "Media is still processing.",
  "Images are still being cleaned.",
  "The video is still being checked.",
  "The video is still processing. Try posting again in a few minutes.",
  "The video could not be processed.",
  HUMAN_VERIFICATION_ERROR_MESSAGE,
])

const isUploadClientError = Schema.is(UploadClientError)

/** The message the composer shows for a failed post or upload. */
function readableComposerError(error: unknown) {
  if (error instanceof Schema.SchemaError)
    return (
      SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues[0]?.message ??
      "Check the post details."
    )
  if (isUploadClientError(error)) return error.message
  const serverMessage = userFacingServerMessage(error)
  if (serverMessage) return serverMessage
  if (error instanceof Error && composerMessages.has(error.message)) return error.message
  return "Your post didn't go through. Try again."
}

/** A step of posting failed. `cause` holds the original error for the message. */
class ComposerError extends Schema.TaggedError<ComposerError, { readonly brand: unique symbol }>()(
  "ComposerError",
  { cause: Schema.Unknown },
) {}

/** The composer stopped before posting. The message tells the author what to do. */
class ComposerMessage extends Schema.TaggedError<
  ComposerMessage,
  { readonly brand: unique symbol }
>()("ComposerMessage", { message: Schema.String }) {}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => ComposerError.make({ cause }) })
}

function stop(message: string) {
  return Effect.fail(ComposerMessage.make({ message }))
}

/** The media state the composer shares with file selection, shared content, and posting. */
export type ComposerMedia = {
  readonly uploads: () => UploadItem[]
  readonly dispatch: (action: UploadAction) => void
  /** Counts media selections. A selection whose number is no longer current is dropped. */
  readonly generation: { current: number }
  readonly setPreparingImageCount: (update: (count: number) => number) => void
  readonly setIsInspectingVideo: (inspecting: boolean) => void
}

/**
 * Uploads one file while the page can cancel it. The page owns the abort signal, so removing the
 * file stops its upload. A failure marks the file as failed and stops the post.
 */
function trackedUpload<A>(
  page: ComposerPage,
  item: UploadItem,
  run: (signal: AbortSignal) => Effect.Effect<A, ComposerError>,
) {
  return Effect.suspend(() => run(page.trackUpload(item.clientId))).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        page.media.dispatch({ type: "ready", clientId: item.clientId })
      }),
    ),
    Effect.tapError(({ cause }) =>
      Effect.sync(() => {
        page.media.dispatch({
          type: "failed",
          clientId: item.clientId,
          error: readableComposerError(cause),
        })
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        page.untrackUpload(item.clientId)
      }),
    ),
  )
}

/** The composer page that a post reports to. */
export type ComposerPage = {
  readonly media: ComposerMedia
  readonly queryClient: QueryClient
  readonly setSubmitError: (error: string | null) => void
  readonly setMediaIds: (ids: string[]) => void
  readonly setMediaId: (id: string) => void
  /** Registers an upload so the author can cancel it, and gives its abort signal. */
  readonly trackUpload: (clientId: string) => AbortSignal
  readonly untrackUpload: (clientId: string) => void
  /** Runs the human verification challenge. Undefined means the challenge is not rendered. */
  readonly solveChallenge: () => Promise<string> | undefined
  readonly resetChallenge: () => void
  /** Clears the saved draft and the form, and lets the page navigate. */
  readonly clearForm: () => void
  readonly openPost: (postId: string) => Promise<void>
}

const uploadImages = Effect.fn("PostComposer.uploadImages")(function* (
  page: ComposerPage,
  postId: string,
  uploads: UploadItem[],
) {
  const assetIds: string[] = []
  for (const uploadBatch of createImageUploadBatches(uploads)) {
    const files = yield* Effect.forEach(
      uploadBatch,
      (item) =>
        Schema.decodeUnknownEffect(imageMimeSchema)(item.mimeType, { errors: "all" }).pipe(
          Effect.map((mimeType) => ({
            filename: item.filename,
            mimeType,
            byteSize: item.file.size,
            altText: item.altText,
          })),
        ),
      { concurrency: 1 },
    ).pipe(Effect.mapError((cause) => ComposerError.make({ cause })))
    // Bounded batches keep D1 requests small and issue upload slots close to their use.
    const intents = yield* attempt(() => createImageUploadIntents({ data: { postId, files } }))
    for (const [index, item] of uploadBatch.entries()) {
      const intent = intents[index]
      if (!intent) return yield* stop("The image upload could not be started.")
      assetIds.push(intent.assetId)
      page.setMediaIds([...assetIds])
      page.media.dispatch({ type: "uploading", clientId: item.clientId, assetId: intent.assetId })
      // Uploads are ordered to preserve media order without D1 writer races.
      yield* trackedUpload(page, item, (signal) =>
        cancelOnAbort(
          uploadImage(
            intent.uploadUrl,
            item.file,
            { filename: item.filename, mimeType: item.mimeType },
            (progress) => {
              page.media.dispatch({ type: "progress", clientId: item.clientId, progress })
            },
          ),
          signal,
          "The image upload was cancelled.",
        ).pipe(Effect.mapError((cause) => ComposerError.make({ cause }))),
      )
    }
  }
  return undefined
})

const uploadPostVideo = Effect.fn("PostComposer.uploadVideo")(function* (
  page: ComposerPage,
  postId: string,
  uploads: UploadItem[],
) {
  const item = uploads[0]
  if (!item) return yield* stop("Choose a video.")
  const intent = yield* attempt(() =>
    createVideoUploadIntent({
      data: {
        postId,
        filename: item.file.name,
        mimeType: item.file.type,
        byteSize: item.file.size,
        thumbnailTimestampPct: item.thumbnailTimestampPct ?? DEFAULT_VIDEO_THUMBNAIL_TIMESTAMP_PCT,
      },
    }),
  )
  page.setMediaId(intent.assetId)
  page.media.dispatch({ type: "uploading", clientId: item.clientId, assetId: intent.assetId })
  return yield* trackedUpload(page, item, (signal) =>
    cancelOnAbort(
      Effect.gen(function* () {
        yield* uploadVideo(intent.uploadUrl, intent.uploadProtocol, item.file, (progress) => {
          page.media.dispatch({ type: "progress", clientId: item.clientId, progress })
        })
        page.media.dispatch({ type: "processing", clientId: item.clientId })
        // The same signal stays registered, so canceling during processing stops the wait.
        yield* waitForVideoProcessing(
          Effect.tryPromise({
            try: () => page.queryClient.query(ownedMediaStatusQueryOptions([intent.assetId])),
            catch: (cause) => ComposerError.make({ cause }),
          }).pipe(Effect.map(([asset]) => asset)),
        )
      }),
      signal,
      "The video upload was cancelled.",
    ).pipe(
      Effect.catchTags({
        UploadClientError: (cause) => Effect.fail(ComposerError.make({ cause })),
        VideoProcessingError: (cause) => Effect.fail(ComposerError.make({ cause })),
      }),
    ),
  )
})

/** Report only the step that failed. Opening an already saved post is a separate action. */
function reportFailure(reason: SubmissionFailureReason) {
  return <A, E, R>(step: Effect.Effect<A, E, R>) =>
    Effect.tapError(step, () =>
      captureAnalyticsEventEffect("post_submission_failed", {
        stage:
          reason === "media_pending" || reason === "media_missing" || reason === "other"
            ? "validation"
            : "publish",
        reason,
      }),
    )
}

const publish = Effect.fn("PostComposer.publish")(function* ({
  page,
  values,
  preparingImageCount,
  isInspectingVideo,
}: {
  readonly page: ComposerPage
  readonly values: ComposerValues
  readonly preparingImageCount: number
  readonly isInspectingVideo: boolean
}) {
  const uploads = page.media.uploads()
  page.setSubmitError(null)
  yield* Effect.gen(function* () {
    const draftInput = yield* Schema.decodeUnknownEffect(postDraftInputSchema)(
      values.type === "text"
        ? {
            type: "text",
            title: values.title,
            textContent: values.textContent,
            tags: values.tags,
            visibility: values.visibility,
          }
        : values.type === "images"
          ? {
              type: "images",
              title: values.title,
              mediaIds: [],
              tags: values.tags,
              visibility: values.visibility,
            }
          : {
              type: "video",
              title: values.title,
              mediaId: null,
              tags: values.tags,
              visibility: values.visibility,
            },
      { errors: "all" },
    ).pipe(
      Effect.mapError((cause) => ComposerError.make({ cause })),
      reportFailure("other"),
    )
    if (values.type === "images" && preparingImageCount > 0) {
      return yield* stop("Images are still being cleaned.").pipe(reportFailure("media_pending"))
    }
    if (values.type === "video" && isInspectingVideo) {
      return yield* stop("The video is still being checked.").pipe(reportFailure("media_pending"))
    }
    if (values.type !== "text" && uploads.length === 0) {
      return yield* stop(
        values.type === "images" ? "Choose at least one image." : "Choose a video.",
      ).pipe(reportFailure("media_missing"))
    }
    const turnstileToken = yield* attempt(() => Promise.resolve(page.solveChallenge())).pipe(
      Effect.filterOrElse(
        (token): token is string => Boolean(token),
        () => stop(HUMAN_VERIFICATION_ERROR_MESSAGE),
      ),
      reportFailure("verification"),
    )
    const draft = yield* attempt(() =>
      createPostDraft({ data: { draft: draftInput, turnstileToken } }),
    ).pipe(reportFailure("draft"))

    if (values.type === "images")
      yield* uploadImages(page, draft.id, uploads).pipe(reportFailure("upload"))
    if (values.type === "video")
      yield* uploadPostVideo(page, draft.id, uploads).pipe(reportFailure("upload"))

    const published = yield* attempt(() =>
      publishPost({ data: { id: draft.id, version: draft.version } }),
    ).pipe(reportFailure("publish"))
    yield* captureAnalyticsEventEffect("post_created", {
      post_type: draftInput.type,
      visibility: draftInput.visibility,
      media_count: draftInput.type === "text" ? 0 : uploads.length,
      tag_count: draftInput.tags.length,
    })
    page.clearForm()
    releaseUploadPreviews(uploads)
    page.media.dispatch({ type: "reset" })
    toast.success("Posted")
    // Cached feeds were loaded before this post existed.
    yield* markPostFeedsStale(page.queryClient).pipe(
      Effect.mapError(({ cause }) => ComposerError.make({ cause })),
    )
    return yield* attempt(() => page.openPost(published.id))
  }).pipe(
    Effect.catchTags({
      ComposerMessage: ({ message }) =>
        Effect.sync(() => {
          page.setSubmitError(message)
        }),
      ComposerError: ({ cause }) =>
        Effect.sync(() => {
          page.setSubmitError(readableComposerError(cause))
        }),
    }),
    Effect.ensuring(
      Effect.sync(() => {
        page.resetChallenge()
      }),
    ),
  )
})

/**
 * Creates the draft, uploads its media in order, and posts it. A failure shows a message above the
 * submit button. It stays alive, so a post that has started finishes after the page closes.
 */
export const publishPostAtom = appRuntime.fn(publish).pipe(Atom.keepAlive)

const selectVideo = Effect.fn("PostComposer.selectVideo")(function* (
  media: ComposerMedia,
  selected: File[],
) {
  const accepted = selected.filter(
    (file) => file.type.startsWith("video/") && file.size <= MAX_VIDEO_UPLOAD_BYTES,
  )
  if (accepted.length !== selected.length) {
    toast.error("Choose a video no larger than 2 GB and no longer than 10 minutes.")
  }
  const video = accepted[0]
  if (!video) return 0

  const preparationGeneration = ++media.generation.current
  media.setIsInspectingVideo(true)
  yield* prepareVideoForUpload(video).pipe(
    Effect.flatMap((prepared) =>
      media.generation.current === preparationGeneration
        ? createUploadItem(video, "video", {
            thumbnailTimestampPct: prepared.thumbnailTimestampPct,
          }).pipe(
            Effect.tap((item) =>
              Effect.sync(() => {
                media.dispatch({ type: "add", items: [item] })
              }),
            ),
          )
        : Effect.void,
    ),
    Effect.catchTag("VideoPreparationError", ({ message }) =>
      Effect.sync(() => {
        toast.error(`Couldn’t add ${video.name}`, { description: message })
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        if (media.generation.current === preparationGeneration) media.setIsInspectingVideo(false)
      }),
    ),
  )
  return 0
})

function failedImage(file: File, description: string) {
  toast.error(`Couldn’t prepare ${file.name}`, { description })
  return null
}

const selectImages = Effect.fn("PostComposer.selectImages")(function* (
  media: ComposerMedia,
  selected: File[],
) {
  media.setPreparingImageCount((count) => count + selected.length)
  const preparationGeneration = ++media.generation.current
  const prepared = []
  for (const file of selected) {
    // Preparation stays ordered to cap peak browser memory for large image dumps.
    const image = yield* prepareImageForUpload(file).pipe(
      Effect.catchTags({
        ImagePreparationError: ({ message }) => Effect.sync(() => failedImage(file, message)),
        ImageReadError: () =>
          Effect.sync(() =>
            failedImage(file, "This image could not be cleaned safely. Try exporting it again."),
          ),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          media.setPreparingImageCount((count) => Math.max(0, count - 1))
        }),
      ),
    )
    if (image) prepared.push(image)
  }
  if (media.generation.current !== preparationGeneration) return 0
  const items = yield* Effect.forEach(
    prepared,
    ({ file, metadata }) => createUploadItem(file, "image", metadata),
    { concurrency: "unbounded" },
  )
  media.dispatch({ type: "add", items })
  return prepared.length
})

/**
 * Checks and prepares chosen files, then adds them to the post. It gives the number of images
 * added. Video and failed files give 0. A newer selection or a cleared post drops the result.
 */
const selectFiles = Effect.fn("PostComposer.selectFiles")(function* ({
  media,
  files,
  type,
  replace = false,
}: {
  readonly media: ComposerMedia
  readonly files: File[]
  readonly type: ComposerValues["type"]
  readonly replace?: boolean
}) {
  const remaining =
    type === "images"
      ? Math.max(0, MAX_IMAGES_PER_POST - (replace ? 0 : media.uploads().length))
      : 1
  if (files.length > remaining) {
    toast.error(
      type === "images"
        ? `A post can contain up to ${MAX_IMAGES_PER_POST.toString()} images.`
        : "A post can contain one video.",
    )
  }
  const selected = files.slice(0, remaining)
  return type === "video"
    ? yield* selectVideo(media, selected)
    : yield* selectImages(media, selected)
})

/** Adds files from the picker. Each selection runs on its own, as the author may add more. */
export const selectComposerFilesAtom = appRuntime.fn(selectFiles, { concurrent: true })

/**
 * Replaces the post with shared content and prepares its images. It fails while other work runs,
 * and when an image could not be prepared, so the share stays on the device to try again.
 */
export const importSharedContentAtom = appRuntime
  .fn(
    Effect.fn("PostComposer.importSharedContent")(function* ({
      media,
      content,
      busy,
      startFrom,
    }: {
      readonly media: ComposerMedia
      readonly content: SharedContent
      readonly busy: boolean
      /** Clears the media and fills the form with these values. */
      readonly startFrom: (values: ComposerValues) => void
    }) {
      if (busy) return yield* stop("Wait for the current operation to finish.")
      const type = content.files.length > 0 ? "images" : "text"
      startFrom({
        ...defaultComposerValues,
        type,
        title: content.title,
        textContent: sharedText(content),
      })
      if (content.files.length === 0) return undefined
      const added = yield* selectFiles({
        media,
        files: content.files,
        type: "images",
        replace: true,
      })
      if (added !== content.files.length) {
        return yield* stop("Some shared images could not be prepared.")
      }
      return undefined
    }),
  )
  .pipe(Atom.keepAlive)

/**
 * Releases the server-side upload of a removed attachment. The upload expires on its own, so a
 * failed request changes nothing for the person writing the post.
 */
export const abortMediaUploadAtom = appRuntime
  .fn(
    Effect.fn("PostComposer.abortMediaUpload")(function* (id: string) {
      yield* attempt(() => abortMediaUpload({ data: { id } })).pipe(
        Effect.catchTag("ComposerError", () => Effect.logDebug("Could not abort media upload")),
      )
    }),
  )
  .pipe(Atom.keepAlive)
