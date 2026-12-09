"use client"

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { useSelector } from "@tanstack/react-store"
import { Schema, SchemaIssue } from "effect"
import {
  FileText,
  Globe2,
  GripVertical,
  HardDrive,
  Images,
  Link2,
  LogIn,
  Send,
  Share2,
  Trash2,
  TriangleAlert,
  Upload,
  Video,
  ZoomIn,
} from "lucide-react"
import { lazy, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent } from "react"
import { toast } from "sonner"

import { AppImage } from "@/components/AppImage"
import { ButtonLink } from "@/components/ButtonLink"
import { CharacterCount } from "@/components/CharacterCount"
import { LightboxLoadingFallback } from "@/components/LoadingStates"
import { SharedContentIntake } from "@/components/SharedContentIntake"
import { TurnstileChallenge, type TurnstileChallengeHandle } from "@/components/TurnstileChallenge"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
} from "@/components/ui/field"
import {
  FileUpload,
  FileUploadDropzone,
  FileUploadList,
  FileUploadTrigger,
  useFileUpload,
} from "@/components/ui/file-upload"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Separator } from "@/components/ui/separator"
import { UnsavedChangesGuard } from "@/components/unsaved-changes-guard"
import {
  MAX_IMAGES_PER_POST,
  MAX_POST_MARKDOWN_LENGTH,
  postDraftInputSchema,
} from "@/domain/validation"
import { useComposerDraft } from "@/hooks/use-composer-draft"
import { useAppForm } from "@/lib/forms/app-form"
import { captureAnalyticsEvent } from "@/lib/integrations/posthog-client"
import { sharedText, type SharedContent } from "@/lib/pwa/share-intake"
import { ownedMediaStatusQueryOptions } from "@/lib/queries/media"
import { markPostFeedsStale } from "@/lib/queries/posts"
import { userFacingServerMessage } from "@/lib/server-function-error"
import { HUMAN_VERIFICATION_ERROR_MESSAGE, TURNSTILE_ACTIONS } from "@/lib/turnstile"
import { ImagePreparationError, prepareImageForUpload } from "@/lib/uploads/image-preparation"
import {
  IMAGE_UPLOAD_ACCEPT,
  IMAGE_UPLOAD_MIME_TYPES,
  MAX_IMAGE_UPLOAD_BYTES,
  createImageUploadBatches,
} from "@/lib/uploads/image-upload-policy"
import {
  createUploadItem,
  releaseUploadPreviews,
  type UploadItem,
} from "@/lib/uploads/media-upload-state"
import { createMediaUploadStore, type MediaUploadStore } from "@/lib/uploads/media-upload-store"
import { UploadClientError, uploadImage, uploadVideo } from "@/lib/uploads/upload-client"
import { waitForVideoProcessing } from "@/lib/uploads/video-processing"
import {
  prepareVideoForUpload,
  VideoPreparationError,
} from "@/lib/uploads/video-thumbnail-selection"
import { MAX_VIDEO_UPLOAD_BYTES } from "@/lib/uploads/video-upload-policy"
import { cn } from "@/lib/utils"
import { DEFAULT_VIDEO_THUMBNAIL_TIMESTAMP_PCT } from "@/lib/video-thumbnail"
import {
  abortMediaUpload,
  createImageUploadIntents,
  createPostDraft,
  createVideoUploadIntent,
  publishPost,
} from "@/server/composer"

const titleSchema = Schema.Trim.check(Schema.isMinLength(1, { message: "Add a title." })).check(
  Schema.isMaxLength(100, { message: "Use 100 characters or fewer." }),
)
const textSchema = Schema.Trim.check(
  Schema.isMinLength(1, { message: "Write something before posting." }),
).check(
  Schema.isMaxLength(MAX_POST_MARKDOWN_LENGTH, { message: "Use 10,000 characters or fewer." }),
)
const tagsSchema = Schema.String.pipe(Schema.Array, Schema.mutable)
  .check(Schema.isMinLength(1, { message: "Add at least one tag." }))
  .check(Schema.isMaxLength(5, { message: "Use at most five tags." }))
const imageMimeSchema = Schema.Literals(IMAGE_UPLOAD_MIME_TYPES)

const loadImageLightbox = () =>
  import("@/components/ImageLightbox").then((module) => ({
    default: module.ImageLightboxViewer,
  }))

const ComposerImageLightbox = lazy(loadImageLightbox)

function preloadImageLightbox() {
  void loadImageLightbox()
}

type ComposerValues = {
  type: "text" | "images" | "video"
  title: string
  textContent: string
  tags: string[]
  visibility: "public" | "unlisted"
  mediaIds: string[]
  mediaId: string | null
}

const defaultValues: ComposerValues = {
  type: "text",
  title: "",
  textContent: "",
  tags: [],
  visibility: "public",
  mediaIds: [],
  mediaId: null,
}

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

/** Enter in a single-line field would submit the whole post, so keep it inside the field. */
function ignoreEnterKey(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter") event.preventDefault()
}

function readableError(error: unknown) {
  if (error instanceof Schema.SchemaError)
    return (
      SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues[0]?.message ??
      "Check the post details."
    )
  if (error instanceof UploadClientError) return error.message
  const serverMessage = userFacingServerMessage(error)
  if (serverMessage) return serverMessage
  if (error instanceof Error && composerMessages.has(error.message)) return error.message
  return "Your post didn't go through. Try again."
}

function fileRejectionMessage(type: "images" | "video", message: string) {
  const maxFiles = type === "images" ? MAX_IMAGES_PER_POST : 1
  if (message === `Maximum ${maxFiles} files allowed`) {
    return type === "images"
      ? `A post can contain up to ${MAX_IMAGES_PER_POST.toString()} images.`
      : "A post can contain one video."
  }

  return type === "images"
    ? "Images must be JPG, PNG, GIF, WebP, or AVIF files no larger than 15 MB."
    : "Choose a video no larger than 2 GB and no longer than 10 minutes."
}

const uploadStatusLabels: Record<UploadItem["status"], string> = {
  queued: "Ready to upload",
  uploading: "Uploading",
  processing: "Processing",
  ready: "Uploaded",
  failed: "Upload failed",
}

function uploadStatusLabel(item: Pick<UploadItem, "kind" | "status">) {
  if (item.kind === "video" && item.status === "processing") return "Processing video"
  return uploadStatusLabels[item.status]
}

/** Moves focus to the first field that failed validation so its error is visible. */
function focusFirstInvalidField(formElement: HTMLFormElement) {
  const invalid = formElement.querySelector<HTMLElement>('[aria-invalid="true"]')
  if (!invalid) return
  const target = invalid.matches("input, textarea, select, button")
    ? invalid
    : invalid.querySelector<HTMLElement>("input, textarea, select, button")
  target?.focus()
}

export function PostComposer({
  userId,
  shareId,
  turnstileSiteKey,
}: {
  userId: string | null
  shareId?: string
  turnstileSiteKey: string
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // oxlint-disable-next-line react/hook-use-state -- The value is initialized once and remains stable for the mount.
  const [uploadStore] = useState(createMediaUploadStore)
  const { dispatch } = uploadStore
  const uploadCount = useSelector(uploadStore.uploads, (items) => items.length)
  const uploadControllers = useRef(new Map<string, AbortController>())
  const mediaPreparationGeneration = useRef(0)
  const turnstile = useRef<TurnstileChallengeHandle>(null)
  const allowNavigationRef = useRef(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [preparingImageCount, setPreparingImageCount] = useState(0)
  const [isInspectingVideo, setIsInspectingVideo] = useState(false)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const form = useAppForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      const uploads = uploadStore.uploads.get()
      setSubmitError(null)
      try {
        const draftInput = await Schema.decodeUnknownPromise(postDraftInputSchema, {
          errors: "all",
        })(
          value.type === "text"
            ? {
                type: "text",
                title: value.title,
                textContent: value.textContent,
                tags: value.tags,
                visibility: value.visibility,
              }
            : value.type === "images"
              ? {
                  type: "images",
                  title: value.title,
                  mediaIds: [],
                  tags: value.tags,
                  visibility: value.visibility,
                }
              : {
                  type: "video",
                  title: value.title,
                  mediaId: null,
                  tags: value.tags,
                  visibility: value.visibility,
                },
        )

        if (value.type === "images" && preparingImageCount > 0) {
          throw new Error("Images are still being cleaned.")
        }
        if (value.type === "video" && isInspectingVideo) {
          throw new Error("The video is still being checked.")
        }
        if (value.type !== "text" && uploads.length === 0) {
          throw new Error(
            value.type === "images" ? "Choose at least one image." : "Choose a video.",
          )
        }
        const turnstileToken = await turnstile.current?.execute()
        if (!turnstileToken) throw new Error(HUMAN_VERIFICATION_ERROR_MESSAGE)
        const draft = await createPostDraft({ data: { draft: draftInput, turnstileToken } })

        if (value.type === "images") {
          const assetIds: string[] = []
          for (const uploadBatch of createImageUploadBatches(uploads)) {
            // Bounded batches keep D1 requests small and issue upload slots close to their use.
            const intents = await createImageUploadIntents({
              data: {
                postId: draft.id,
                files: await Promise.all(
                  uploadBatch.map(async (item) => ({
                    filename: item.filename,
                    mimeType: await Schema.decodeUnknownPromise(imageMimeSchema, {
                      errors: "all",
                    })(item.mimeType),
                    byteSize: item.file.size,
                    altText: item.altText,
                  })),
                ),
              },
            })
            for (const [index, item] of uploadBatch.entries()) {
              const intent = intents[index]
              if (!intent) throw new Error("The image upload could not be started.")
              assetIds.push(intent.assetId)
              form.setFieldValue("mediaIds", [...assetIds])
              dispatch({ type: "uploading", clientId: item.clientId, assetId: intent.assetId })
              const controller = new AbortController()
              uploadControllers.current.set(item.clientId, controller)
              try {
                // Uploads are ordered to preserve media order without D1 writer races.
                await uploadImage(
                  intent.uploadUrl,
                  item.file,
                  { filename: item.filename, mimeType: item.mimeType },
                  (progress) => {
                    dispatch({ type: "progress", clientId: item.clientId, progress })
                  },
                  controller.signal,
                )
                dispatch({ type: "ready", clientId: item.clientId })
              } catch (error) {
                dispatch({ type: "failed", clientId: item.clientId, error: readableError(error) })
                throw error
              } finally {
                uploadControllers.current.delete(item.clientId)
              }
            }
          }
        }

        if (value.type === "video") {
          const item = uploads[0]
          if (!item) throw new Error("Choose a video.")
          const intent = await createVideoUploadIntent({
            data: {
              postId: draft.id,
              filename: item.file.name,
              mimeType: item.file.type,
              byteSize: item.file.size,
              thumbnailTimestampPct:
                item.thumbnailTimestampPct ?? DEFAULT_VIDEO_THUMBNAIL_TIMESTAMP_PCT,
            },
          })
          form.setFieldValue("mediaId", intent.assetId)
          dispatch({ type: "uploading", clientId: item.clientId, assetId: intent.assetId })
          const controller = new AbortController()
          uploadControllers.current.set(item.clientId, controller)
          try {
            await uploadVideo(
              intent.uploadUrl,
              intent.uploadProtocol,
              item.file,
              (progress) => {
                dispatch({ type: "progress", clientId: item.clientId, progress })
              },
              controller.signal,
            )
            dispatch({ type: "processing", clientId: item.clientId })
            // Keep the controller registered so canceling during processing stops the wait.
            await waitForVideoProcessing(async () => {
              const [asset] = await queryClient.query(
                ownedMediaStatusQueryOptions([intent.assetId]),
              )
              return asset
            }, controller.signal)
            dispatch({ type: "ready", clientId: item.clientId })
          } catch (error) {
            dispatch({ type: "failed", clientId: item.clientId, error: readableError(error) })
            throw error
          } finally {
            uploadControllers.current.delete(item.clientId)
          }
        }

        const published = await publishPost({ data: { id: draft.id, version: draft.version } })
        captureAnalyticsEvent("post_created", {
          post_type: draftInput.type,
          visibility: draftInput.visibility,
          media_count: draftInput.type === "text" ? 0 : uploads.length,
          tag_count: draftInput.tags.length,
        })
        localDraft.clearAfterPosting()
        allowNavigationRef.current = true
        form.reset()
        releaseUploadPreviews(uploads)
        dispatch({ type: "reset" })
        toast.success("Posted")
        // Cached feeds were loaded before this post existed.
        await markPostFeedsStale(queryClient)
        await navigate({ to: "/post/$postId", params: { postId: published.id } })
      } catch (error) {
        setSubmitError(readableError(error))
      } finally {
        turnstile.current?.reset()
      }
    },
  })

  const localDraft = useComposerDraft(userId, form)
  const isSubmitting = useSelector(form.store, (state) => state.isSubmitting)

  useEffect(
    () => () => {
      releaseUploadPreviews(uploadStore.uploads.get())
    },
    [uploadStore],
  )

  if (!userId) {
    return (
      // A standing notice, not an error, so it should not interrupt the page announcement.
      <Alert role="note">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Sign in to post</AlertTitle>
        <AlertDescription layout="stack" className="items-start">
          <p>You need an account before you can save a draft or upload anything.</p>
          {shareId && (
            <p>Your shared content stays on this device for up to one hour while you sign in.</p>
          )}
          <ButtonLink
            render={
              <Link
                to="/auth/$authView"
                params={{ authView: "sign-in" }}
                search={{
                  redirectTo: `/posts/new${shareId ? `?shareId=${encodeURIComponent(shareId)}` : ""}`,
                }}
              />
            }
          >
            <LogIn aria-hidden="true" data-icon="inline-start" />
            Sign in
          </ButtonLink>
        </AlertDescription>
      </Alert>
    )
  }

  function clearMedia() {
    mediaPreparationGeneration.current += 1
    setIsInspectingVideo(false)
    releaseUploadPreviews(uploadStore.uploads.get())
    dispatch({ type: "reset" })
    form.setFieldValue("mediaIds", [])
    form.setFieldValue("mediaId", null)
  }

  async function importSharedContent(content: SharedContent) {
    if (isSubmitting || preparingImageCount > 0 || isInspectingVideo)
      throw new Error("Wait for the current operation to finish.")
    clearMedia()
    const type = content.files.length > 0 ? "images" : "text"
    form.reset(
      { ...defaultValues, type, title: content.title, textContent: sharedText(content) },
      { keepDefaultValues: true },
    )
    localDraft.resume()
    if (
      content.files.length > 0 &&
      (await selectFiles(content.files, "images", true)) !== content.files.length
    ) {
      throw new Error("Some shared images could not be prepared.")
    }
  }

  async function selectFiles(files: File[], type: ComposerValues["type"], replace = false) {
    const remaining =
      type === "images"
        ? Math.max(0, MAX_IMAGES_PER_POST - (replace ? 0 : uploadStore.uploads.get().length))
        : 1
    if (files.length > remaining) {
      toast.error(
        type === "images"
          ? `A post can contain up to ${MAX_IMAGES_PER_POST.toString()} images.`
          : "A post can contain one video.",
      )
    }

    const selected = files.slice(0, remaining)
    if (type === "video") {
      const accepted = selected.filter(
        (file) => file.type.startsWith("video/") && file.size <= MAX_VIDEO_UPLOAD_BYTES,
      )
      if (accepted.length !== selected.length) {
        toast.error("Choose a video no larger than 2 GB and no longer than 10 minutes.")
      }
      const video = accepted[0]
      if (!video) return 0

      const preparationGeneration = ++mediaPreparationGeneration.current
      setIsInspectingVideo(true)
      try {
        const prepared = await prepareVideoForUpload(video)
        if (mediaPreparationGeneration.current === preparationGeneration) {
          dispatch({
            type: "add",
            items: [
              createUploadItem(video, "video", {
                thumbnailTimestampPct: prepared.thumbnailTimestampPct,
              }),
            ],
          })
        }
      } catch (error) {
        toast.error(`Couldn’t add ${video.name}`, {
          description:
            error instanceof VideoPreparationError
              ? error.message
              : "This video could not be read. Try exporting it again.",
        })
      } finally {
        if (mediaPreparationGeneration.current === preparationGeneration) {
          setIsInspectingVideo(false)
        }
      }
      return 0
    }

    setPreparingImageCount((count) => count + selected.length)
    const preparationGeneration = ++mediaPreparationGeneration.current
    const prepared = []
    for (const file of selected) {
      try {
        // Preparation stays ordered to cap peak browser memory for large image dumps.
        prepared.push(await prepareImageForUpload(file))
      } catch (error) {
        toast.error(`Couldn’t prepare ${file.name}`, {
          description:
            error instanceof ImagePreparationError
              ? error.message
              : "This image could not be cleaned safely. Try exporting it again.",
        })
      } finally {
        setPreparingImageCount((count) => Math.max(0, count - 1))
      }
    }
    if (mediaPreparationGeneration.current === preparationGeneration) {
      dispatch({
        type: "add",
        items: prepared.map(({ file, metadata }) => createUploadItem(file, "image", metadata)),
      })
      return prepared.length
    }
    return 0
  }

  function handleDragEnd(event: DragEndEvent) {
    if (!event.over || event.active.id === event.over.id) return
    dispatch({ type: "reorder", activeId: String(event.active.id), overId: String(event.over.id) })
  }

  function cancelUpload(item: UploadItem) {
    uploadControllers.current.get(item.clientId)?.abort()
    if (item.assetId) {
      void abortMediaUpload({ data: { id: item.assetId } }).catch(() => undefined)
    }
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
    dispatch({ type: "remove", clientId: item.clientId })
  }

  return (
    <form
      className="grid gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        const formElement = event.currentTarget
        void (async () => {
          await form.handleSubmit()
          if (form.state.isValid) return
          requestAnimationFrame(() => {
            focusFirstInvalidField(formElement)
          })
        })()
      }}
    >
      <form.AppForm>
        {shareId && (
          <SharedContentIntake
            key={shareId}
            shareId={shareId}
            userId={userId}
            onImport={importSharedContent}
          />
        )}
        {localDraft.recovery && (
          <Alert>
            <AlertTitle>Restore your text draft?</AlertTitle>
            <AlertDescription layout="stack">
              <p>
                A draft is saved on this device. Restoring it replaces the current form. Images and
                videos must be selected again.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={isSubmitting || preparingImageCount > 0 || isInspectingVideo}
                  onClick={() => {
                    clearMedia()
                    if (localDraft.recovery)
                      form.reset(
                        { ...defaultValues, ...localDraft.recovery },
                        { keepDefaultValues: true },
                      )
                    localDraft.resume()
                  }}
                >
                  Restore draft
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={localDraft.resume}
                >
                  Discard saved draft
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => (
            <UnsavedChangesGuard
              allowNavigationRef={allowNavigationRef}
              enabled={isDirty || uploadCount > 0}
              description="Text and post details may be recovered from this device. Selected files and upload progress will be lost if you leave."
            />
          )}
        </form.Subscribe>
        {/* The page heading already names this part, so the main fields need no legend. */}
        <FieldGroup>
          <form.AppField name="type" listeners={{ onChange: clearMedia }}>
            {(field) => (
              <field.ChoiceField
                label="Post type"
                options={[
                  { icon: FileText, label: "Text", value: "text" },
                  { icon: Images, label: "Images", value: "images" },
                  { icon: Video, label: "Video", value: "video" },
                ]}
              />
            )}
          </form.AppField>
          <form.AppField
            name="title"
            validators={{
              onBlur: Schema.toStandardSchemaV1(titleSchema, { parseOptions: { errors: "all" } }),
            }}
          >
            {(field) => <field.TextField label="Title" maxLength={100} />}
          </form.AppField>
          <form.Subscribe selector={(state) => state.values.type}>
            {(type) =>
              type === "text" ? (
                <form.AppField
                  name="textContent"
                  validators={{
                    onBlur: Schema.toStandardSchemaV1(textSchema, {
                      parseOptions: { errors: "all" },
                    }),
                  }}
                >
                  {(field) => (
                    <field.MarkdownField label="Text" maxLength={MAX_POST_MARKDOWN_LENGTH} />
                  )}
                </form.AppField>
              ) : (
                <MediaPicker
                  type={type}
                  uploadStore={uploadStore}
                  preparingImageCount={preparingImageCount}
                  isInspectingVideo={isInspectingVideo}
                  isSubmitting={isSubmitting}
                  sensors={sensors}
                  onFiles={async (files, kind) => {
                    await selectFiles(files, kind)
                  }}
                  onRemove={(item) => {
                    cancelUpload(item)
                  }}
                  onAltText={(clientId, altText) => {
                    dispatch({ type: "alt-text", clientId, altText })
                  }}
                  onDragEnd={handleDragEnd}
                />
              )
            }
          </form.Subscribe>
        </FieldGroup>

        <Separator />

        <FieldSet>
          <FieldLegend>
            <Share2 aria-hidden="true" className="size-4 text-muted-foreground" />
            Sharing
          </FieldLegend>
          <FieldGroup>
            <form.AppField
              name="tags"
              validators={{
                onBlur: Schema.toStandardSchemaV1(tagsSchema, { parseOptions: { errors: "all" } }),
              }}
            >
              {(field) => (
                <field.TagsField
                  label="Tags"
                  description="Add 1 to 5 tags. Press Enter, type a comma, or choose Add."
                />
              )}
            </form.AppField>
            <form.AppField name="visibility">
              {(field) => (
                <field.ChoiceField
                  label="Visibility"
                  description="Unlisted means anyone with the link can view it. It is not private."
                  options={[
                    { icon: Globe2, label: "Public", value: "public" },
                    { icon: Link2, label: "Unlisted", value: "unlisted" },
                  ]}
                />
              )}
            </form.AppField>
          </FieldGroup>
        </FieldSet>

        {submitError ? (
          <Alert variant="destructive">
            <TriangleAlert aria-hidden="true" />
            <AlertTitle>Couldn’t post this</AlertTitle>
            <AlertDescription>{submitError}</AlertDescription>
          </Alert>
        ) : null}

        <FieldSeparator />
        <Field orientation="horizontal" className="flex-wrap justify-end">
          <p className="mr-auto flex basis-full items-start gap-2 text-sm text-muted-foreground sm:grow sm:basis-0">
            {localDraft.unavailable ? (
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <HardDrive aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            )}
            {localDraft.unavailable
              ? "This browser can’t keep a backup draft. Keep this page open until you post."
              : "Text and details stay on this device for 7 days. Files don’t, and signing out clears them."}
          </p>
          <TurnstileChallenge
            ref={turnstile}
            action={TURNSTILE_ACTIONS.createPost}
            siteKey={turnstileSiteKey}
          />
          <form.SubmitButton className="sm:min-w-36">
            <Send aria-hidden="true" data-icon="inline-start" />
            Post it
          </form.SubmitButton>
        </Field>
      </form.AppForm>
    </form>
  )
}

function MediaDropzonePrompt({
  type,
  preparingImageCount,
  isInspectingVideo,
}: {
  readonly type: "images" | "video"
  readonly preparingImageCount: number
  readonly isInspectingVideo: boolean
}) {
  const dragOver = useFileUpload((state) => state.dragOver)
  const mediaLabel = type === "images" ? "images" : "a video"
  const draggedMediaLabel = type === "images" ? "these images" : "this video"
  const pendingCheckMessage =
    type === "images"
      ? "They’ll be checked before they’re added."
      : "It’ll be checked before it’s added."

  return (
    <>
      <Upload
        aria-hidden="true"
        className={cn(
          "text-muted-foreground transition-colors",
          dragOver ? "text-primary" : undefined,
        )}
      />
      <div className="flex max-w-sm flex-col items-center gap-1 text-center">
        <p role="status" className={cn("font-medium", dragOver ? "text-primary" : undefined)}>
          {isInspectingVideo
            ? "Checking video"
            : preparingImageCount > 0
              ? `Cleaning ${preparingImageCount} ${preparingImageCount === 1 ? "image" : "images"}`
              : dragOver
                ? `Release to add ${draggedMediaLabel}`
                : `Drop ${mediaLabel} here`}
        </p>
        <p className="text-sm text-muted-foreground">
          {isInspectingVideo
            ? "Checking its length and choosing a preview frame."
            : preparingImageCount > 0
              ? "Removing hidden data and trimming oversized photos before upload."
              : dragOver
                ? pendingCheckMessage
                : "You can also paste from your clipboard."}
        </p>
      </div>
    </>
  )
}

function MediaPicker({
  type,
  uploadStore,
  preparingImageCount,
  isInspectingVideo,
  isSubmitting,
  sensors,
  onFiles,
  onRemove,
  onAltText,
  onDragEnd,
}: {
  type: "images" | "video"
  uploadStore: MediaUploadStore
  preparingImageCount: number
  isInspectingVideo: boolean
  isSubmitting: boolean
  sensors: ReturnType<typeof useSensors>
  onFiles: (files: File[], type: ComposerValues["type"]) => Promise<void>
  onRemove: (item: UploadItem) => void
  onAltText: (clientId: string, altText: string) => void
  onDragEnd: (event: DragEndEvent) => void
}) {
  // dnd-kit numbers its accessibility IDs with a module counter that differs between the
  // server and the browser. A React ID keeps the server HTML and hydration in step.
  const dndContextId = useId()
  const uploads = useSelector(uploadStore.pickerItems)
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null)
  const accept = type === "images" ? IMAGE_UPLOAD_ACCEPT : "video/*"
  const limit =
    type === "images"
      ? `JPG, PNG, GIF, WebP, or AVIF. Up to ${MAX_IMAGES_PER_POST.toString()} files, 15 MB and 80 megapixels each, or 8 megapixels for GIFs.`
      : "One video, up to 2 GB and 10 minutes."
  const inputLabel = `Choose ${type === "images" ? "images" : "a video"} to upload`
  const imageUploads = uploads.filter(
    (item): item is (typeof uploads)[number] & { previewUrl: string } =>
      item.kind === "image" && item.previewUrl !== null,
  )
  const selectedImageIndex =
    selectedImageId === null
      ? -1
      : imageUploads.findIndex((item) => item.clientId === selectedImageId)
  const imageSlides = imageUploads.map((item) => ({
    src: item.previewUrl,
    alt: item.altText.trim() || item.filename,
  }))

  function changeLightboxImage(index: number) {
    const image = imageUploads[index]
    if (image) setSelectedImageId(image.clientId)
  }

  return (
    <div className="grid gap-4">
      <FileUpload
        value={uploads.map(({ file }) => file)}
        accept={accept}
        maxFiles={type === "images" ? MAX_IMAGES_PER_POST : 1}
        maxSize={type === "images" ? MAX_IMAGE_UPLOAD_BYTES : MAX_VIDEO_UPLOAD_BYTES}
        label={inputLabel}
        multiple={type === "images"}
        disabled={
          isSubmitting ||
          preparingImageCount > 0 ||
          isInspectingVideo ||
          (type === "video" && uploads.length > 0)
        }
        onAccept={(files) => void onFiles(files, type)}
        onFileReject={(_, message) => {
          toast.error(fileRejectionMessage(type, message), {
            id: `composer-${type}-file-rejection`,
          })
        }}
      >
        <FileUploadDropzone
          aria-label={type === "images" ? "Image dropzone" : "Video dropzone"}
          className="min-h-40 data-dragging:border-primary data-dragging:bg-primary/5 data-dragging:ring-3 data-dragging:ring-primary/15"
        >
          <MediaDropzonePrompt
            type={type}
            preparingImageCount={preparingImageCount}
            isInspectingVideo={isInspectingVideo}
          />
          <FileUploadTrigger render={<Button type="button" variant="outline" size="sm" />}>
            <Upload aria-hidden="true" data-icon="inline-start" />
            {type === "images" ? "Browse images" : "Browse for a video"}
          </FileUploadTrigger>
          <p className="max-w-sm text-xs text-muted-foreground">{limit}</p>
        </FileUploadDropzone>

        <FileUploadList>
          <DndContext
            id={dndContextId}
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={onDragEnd}
          >
            <SortableContext
              items={uploads.map((item) => item.clientId)}
              strategy={verticalListSortingStrategy}
            >
              {uploads.map((item) => (
                <SortableUpload
                  key={item.clientId}
                  clientId={item.clientId}
                  uploadStore={uploadStore}
                  isSubmitting={isSubmitting}
                  onRemove={onRemove}
                  onAltText={onAltText}
                  onView={setSelectedImageId}
                />
              ))}
            </SortableContext>
          </DndContext>
        </FileUploadList>
      </FileUpload>
      {selectedImageIndex >= 0 ? (
        <Suspense fallback={<LightboxLoadingFallback />}>
          <ComposerImageLightbox
            slides={imageSlides}
            label="Selected image viewer"
            galleryLabel="Selected post images"
            index={selectedImageIndex}
            onClose={() => {
              setSelectedImageId(null)
            }}
            onIndexChange={changeLightboxImage}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

function SortableUpload({
  clientId,
  uploadStore,
  isSubmitting,
  onRemove,
  onAltText,
  onView,
}: {
  clientId: string
  uploadStore: MediaUploadStore
  isSubmitting: boolean
  onRemove: (item: UploadItem) => void
  onAltText: (clientId: string, altText: string) => void
  onView: (clientId: string) => void
}) {
  const item = useSelector(uploadStore.uploads, (items) =>
    items.find((upload) => upload.clientId === clientId),
  )
  if (!item) return null
  return (
    <UploadRow
      item={item}
      isSubmitting={isSubmitting}
      onRemove={onRemove}
      onAltText={onAltText}
      onView={onView}
    />
  )
}

function UploadRow({
  item,
  isSubmitting,
  onRemove,
  onAltText,
  onView,
}: {
  item: UploadItem
  isSubmitting: boolean
  onRemove: (item: UploadItem) => void
  onAltText: (clientId: string, altText: string) => void
  onView: (clientId: string) => void
}) {
  // Every submit attempt creates a fresh draft and uploads all files again, so files stay
  // editable after a failed attempt. While a submit runs, only active uploads can be canceled.
  const dragDisabled = item.kind === "video" || isSubmitting
  const editDisabled = isSubmitting
  const removeDisabled = isSubmitting && item.status !== "uploading" && item.status !== "processing"
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: item.clientId,
    disabled: dragDisabled,
  })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }
  const altTextId = `alt-text-${item.clientId}`
  const altTextDescriptionId = `${altTextId}-description`

  return (
    <Item
      ref={setNodeRef}
      style={style}
      role="listitem"
      variant="outline"
      className="items-start rounded-none bg-background p-3"
    >
      {item.previewUrl ? (
        <ItemMedia variant="image" className="size-14 rounded-none">
          <button
            type="button"
            className="relative size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            aria-label={`View ${item.filename} full size`}
            onPointerEnter={preloadImageLightbox}
            onFocus={preloadImageLightbox}
            onClick={() => {
              onView(item.clientId)
            }}
          >
            <AppImage src={item.previewUrl} alt="" className="size-full object-cover" />
            <span className="absolute right-1 bottom-1 grid size-5 place-items-center bg-background/90 text-foreground">
              <ZoomIn aria-hidden="true" className="size-3.5" />
            </span>
          </button>
        </ItemMedia>
      ) : (
        <ItemMedia variant="icon" className="size-14 bg-muted">
          <Video aria-hidden="true" />
        </ItemMedia>
      )}
      <ItemContent className="min-w-0">
        <ItemTitle lines="none" className="w-full min-w-0">
          {/* line-clamp-none makes the title a block, so the row needs its own flex. */}
          <span className="flex w-full min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-ml-2 cursor-grab text-muted-foreground active:cursor-grabbing disabled:cursor-default"
              aria-label={`Reorder ${item.filename}`}
              disabled={dragDisabled}
              {...attributes}
              {...listeners}
            >
              <GripVertical aria-hidden="true" />
            </Button>
            <span className="min-w-0 truncate">{item.filename}</span>
          </span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none text-xs">
          {(item.file.size / 1024 / 1024).toFixed(1)} MB · {uploadStatusLabel(item)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`${item.status === "uploading" || item.status === "processing" ? "Cancel upload of" : "Remove"} ${item.filename}`}
          disabled={removeDisabled}
          onClick={() => {
            onRemove(item)
          }}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </ItemActions>
      {item.kind === "image" || item.status !== "queued" || item.error ? (
        <ItemFooter className="items-start">
          <div className="grid min-w-0 flex-1 gap-3">
            {item.kind === "image" ? (
              <Field className="gap-2" data-disabled={editDisabled || undefined}>
                <FieldLabel htmlFor={altTextId}>
                  Alt text <span className="sr-only">for {item.filename}</span>
                </FieldLabel>
                <InputGroup data-disabled={editDisabled || undefined}>
                  <InputGroupInput
                    id={altTextId}
                    value={item.altText}
                    maxLength={300}
                    placeholder="Describe this image…"
                    autoComplete="off"
                    disabled={editDisabled}
                    aria-describedby={altTextDescriptionId}
                    onKeyDown={ignoreEnterKey}
                    onChange={(event) => {
                      onAltText(item.clientId, event.currentTarget.value)
                    }}
                  />
                  <InputGroupAddon align="inline-end">
                    <CharacterCount length={item.altText.length} maxLength={300} />
                  </InputGroupAddon>
                </InputGroup>
                <FieldDescription id={altTextDescriptionId}>
                  Optional. Describe what matters in the image, or leave this empty for a decorative
                  image.
                </FieldDescription>
              </Field>
            ) : null}
            {item.status !== "queued" ? (
              <Progress value={item.progress} className="gap-1">
                <ProgressLabel className="sr-only">
                  Upload progress for {item.filename}
                </ProgressLabel>
                <ProgressValue />
              </Progress>
            ) : null}
            {item.error ? (
              <Alert variant="destructive" className="py-2">
                <TriangleAlert aria-hidden="true" />
                <AlertTitle>Upload failed</AlertTitle>
                <AlertDescription className="overflow-hidden text-xs">
                  {item.error}
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        </ItemFooter>
      ) : null}
    </Item>
  )
}
