import type { QueryClient } from "@tanstack/react-query"
import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"
import { toast } from "sonner"

import { appRuntime } from "@/lib/atom-runtime"
import { refreshAfterPostChange } from "@/lib/queries/posts"
import { ServerFunctionClientError } from "@/lib/server-function-error"
import {
  PostEditImagesError,
  uploadPostEditImages,
  type EditablePostImage,
} from "@/lib/uploads/post-edit-images"
import { UploadClientError } from "@/lib/uploads/upload-client"
import type { getOwnedPostForEditing } from "@/server/composer"
import { deletePost, updatePost } from "@/server/composer"

type EditablePost = Awaited<ReturnType<typeof getOwnedPostForEditing>>

export type EditPostValues = {
  readonly title: string
  readonly textContent: string
  readonly tags: string[]
  readonly visibility: "public" | "unlisted"
  readonly images: EditablePostImage[]
}

class PostEditError extends Schema.TaggedError<PostEditError, { readonly brand: unique symbol }>()(
  "PostEditError",
  { cause: Schema.Unknown },
) {}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => PostEditError.make({ cause }) })
}

const isPostEditImagesError = Schema.is(PostEditImagesError)
const isUploadClientError = Schema.is(UploadClientError)

function saveErrorMessage(error: unknown): string {
  const cause = isPostEditImagesError(error) ? error.cause : error
  return cause instanceof ServerFunctionClientError || isUploadClientError(cause)
    ? cause.message
    : "The post could not be updated. Reload the page and try again."
}

/** The page state a save or delete reports to. */
type EditPostPage = {
  readonly post: EditablePost
  readonly queryClient: QueryClient
  /** Lets the unsaved changes guard allow the navigation that follows a save or delete. */
  readonly allowNavigation: () => void
  readonly setError: (error: string | null) => void
}

const savePost = Effect.fn("PostEdit.save")(function* ({
  post,
  queryClient,
  allowNavigation,
  setError,
  values,
  preparingImages,
  onImageReady,
  setUploadProgress,
  openPost,
}: EditPostPage & {
  readonly values: EditPostValues
  readonly preparingImages: boolean
  readonly onImageReady: (clientId: string, id: string) => void
  readonly setUploadProgress: (progress: { filename: string; progress: number } | null) => void
  readonly openPost: () => Promise<void>
}) {
  setError(null)
  if (preparingImages) {
    setError("Wait for the images to finish cleaning.")
    return
  }
  if (post.type === "images" && values.images.length === 0) {
    setError("Keep at least one image before saving.")
    return
  }
  yield* Effect.gen(function* () {
    const images =
      post.type === "images"
        ? yield* uploadPostEditImages(post.id, values.images, {
            onReady: onImageReady,
            onProgress: (filename, progress) => {
              setUploadProgress({ filename, progress })
            },
          }).pipe(Effect.mapError((cause) => PostEditError.make({ cause })))
        : undefined
    yield* attempt(() =>
      updatePost({
        data: {
          id: post.id,
          version: post.version,
          title: values.title,
          textContent: post.type === "text" ? values.textContent : null,
          tags: values.tags,
          visibility: values.visibility,
          images,
        },
      }),
    )
    allowNavigation()
    yield* attempt(() => refreshAfterPostChange(queryClient, post.id))
    toast.success("Post updated")
    yield* attempt(openPost)
  }).pipe(
    Effect.catchTag("PostEditError", (error) =>
      Effect.sync(() => {
        setError(saveErrorMessage(error.cause))
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        setUploadProgress(null)
      }),
    ),
  )
})

/** Saves the edit form. It stays alive, so a save finishes after the page navigates away. */
export const savePostAtom = appRuntime.fn(savePost).pipe(Atom.keepAlive)

const removePost = Effect.fn("PostEdit.remove")(function* ({
  post,
  queryClient,
  allowNavigation,
  setError,
  setDeleting,
  openHome,
}: EditPostPage & {
  readonly setDeleting: (deleting: boolean) => void
  readonly openHome: () => Promise<void>
}) {
  setDeleting(true)
  setError(null)
  yield* Effect.gen(function* () {
    yield* attempt(() => deletePost({ data: { id: post.id, version: post.version } }))
    allowNavigation()
    yield* attempt(() => refreshAfterPostChange(queryClient, post.id))
    toast.success("Post deleted")
    yield* attempt(openHome)
  }).pipe(
    Effect.catchTag("PostEditError", () =>
      Effect.sync(() => {
        // The confirmation dialog covers the page alert, so report the failure where it is visible.
        toast.error("The post could not be deleted. Try again.")
        setError("The post could not be deleted. Try again.")
        setDeleting(false)
      }),
    ),
  )
})

/** Deletes the post. It stays alive, so the delete finishes after the page navigates away. */
export const removePostAtom = appRuntime.fn(removePost).pipe(Atom.keepAlive)
