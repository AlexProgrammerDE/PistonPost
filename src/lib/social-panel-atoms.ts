import type { QueryClient } from "@tanstack/react-query"
import { DateTime, Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"
import { startTransition } from "react"
import { toast } from "sonner"

import { appRuntime } from "@/lib/atom-runtime"
import { runEffectBoundary } from "@/lib/effect-boundary"
import { captureAnalyticsEventEffect } from "@/lib/integrations/posthog-client"
import { applyConfirmedHeart, refreshAfterCommentChange } from "@/lib/queries/social"
import { userFacingServerMessage } from "@/lib/server-function-error"
import { randomUuid } from "@/lib/server-uuid"
import type { getDiscussion } from "@/server/social"
import { createComment, deleteComment, setHeart } from "@/server/social"

/** Keep optimistic UI pending until the mutation settles. The mutation reports its own failure. */
export function waitForSocialTransition(pending: Promise<unknown>) {
  return runEffectBoundary(
    attempt(() => pending).pipe(
      Effect.asVoid,
      Effect.catch(() => Effect.logDebug("Social mutation failed")),
    ),
  )
}

export type DiscussionComment = Awaited<ReturnType<typeof getDiscussion>>["comments"][number]
export type CommentPage = DiscussionComment & { optimistic?: boolean }

/** A failed discussion request. `cause` holds the original error, so its server message survives. */
class SocialActionError extends Schema.TaggedError<
  SocialActionError,
  { readonly brand: unique symbol }
>()("SocialActionError", { cause: Schema.Unknown }) {}

const isSocialActionError = Schema.is(SocialActionError)

/** The message the server gave for a failed discussion request, if any. */
export function socialActionMessage(error: unknown) {
  return userFacingServerMessage(isSocialActionError(error) ? error.cause : error)
}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => SocialActionError.make({ cause }) })
}

/**
 * Saves a heart and writes the confirmed count to the caches. It is the heart mutation's function
 * on the post page and in feeds, so TanStack Query keeps the pending and error state. It stays
 * alive, so a heart finishes after the page closes.
 */
export const saveHeartAtom = Atom.family((postId: string) =>
  appRuntime
    .fn(
      Effect.fn("SocialPanel.saveHeart")(function* ({
        active,
        viewerId,
        queryClient,
        placement,
      }: {
        readonly active: boolean
        readonly viewerId: string | null
        readonly queryClient: QueryClient
        readonly placement: "post" | "feed"
      }) {
        const { heartCount } = yield* attempt(() => setHeart({ data: { postId, active } }))
        if (active) yield* captureAnalyticsEventEffect("post_hearted", { placement })
        if (!viewerId) return
        yield* applyConfirmedHeart(queryClient, { viewerId, postId, active, heartCount }).pipe(
          Effect.mapError(({ cause }) => SocialActionError.make({ cause })),
        )
      }),
    )
    .pipe(Atom.keepAlive),
)

/** Posts a comment and refreshes the discussion. It is the comment mutation's function. */
export const createCommentAtom = Atom.family((postId: string) =>
  appRuntime
    .fn(
      Effect.fn("SocialPanel.createComment")(function* ({
        content,
        parentCommentId,
        queryClient,
      }: {
        readonly content: string
        readonly parentCommentId?: string
        readonly queryClient: QueryClient
      }) {
        yield* attempt(() => createComment({ data: { postId, content, parentCommentId } }))
        yield* captureAnalyticsEventEffect("comment_created", {
          is_reply: parentCommentId !== undefined,
        })
        yield* refreshAfterCommentChange(queryClient, postId).pipe(
          Effect.mapError(({ cause }) => SocialActionError.make({ cause })),
        )
      }),
    )
    .pipe(Atom.keepAlive),
)

/** Deletes a comment and refreshes the discussion. It is the delete mutation's function. */
export const deleteCommentAtom = Atom.family((postId: string) =>
  appRuntime
    .fn(
      Effect.fn("SocialPanel.deleteComment")(function* ({
        id,
        queryClient,
      }: {
        readonly id: string
        readonly queryClient: QueryClient
      }) {
        yield* attempt(() => deleteComment({ data: { id } }))
        toast.success("Comment deleted.")
        yield* refreshAfterCommentChange(queryClient, postId).pipe(
          Effect.mapError(({ cause }) => SocialActionError.make({ cause })),
        )
      }),
    )
    .pipe(Atom.keepAlive),
)

/**
 * Shows the comment at once, posts it, and clears the form once it is saved. The optimistic row
 * stays in a React transition until the request settles. A failure shows a toast and keeps the
 * text. The form waits for this, so a second press cannot post the comment twice.
 */
export const submitCommentAtom = Atom.family((_postId: string) =>
  appRuntime
    .fn(
      Effect.fn("SocialPanel.submitComment")(function* ({
        content,
        parentCommentId,
        viewerId,
        addOptimisticComment,
        postComment,
        onPosted,
      }: {
        readonly content: string
        readonly parentCommentId: string | undefined
        readonly viewerId: string
        readonly addOptimisticComment: (comment: CommentPage) => void
        readonly postComment: (input: {
          readonly content: string
          readonly parentCommentId?: string
        }) => Promise<void>
        readonly onPosted: () => void
      }) {
        const pendingId = `pending-${yield* randomUuid}`
        const now = yield* DateTime.nowAsDate
        yield* attempt(() => {
          const posted = postComment({ content, parentCommentId })
          startTransition(() => {
            addOptimisticComment({
              id: pendingId,
              content,
              createdAt: now,
              updatedAt: now,
              authorId: viewerId,
              parentId: parentCommentId ?? null,
              authorName: "You",
              // The handle is unknown until the comment saves, so the row shows no handle.
              authorUsername: "",
              authorImage: null,
              optimistic: true,
            })
            // The transition only waits for the request. Its failure is handled below.
            return waitForSocialTransition(posted)
          })
          return posted
        }).pipe(
          Effect.match({
            onSuccess: onPosted,
            onFailure: ({ cause }) => {
              toast.error(socialActionMessage(cause) ?? "The comment could not be posted.")
            },
          }),
        )
      }),
    )
    .pipe(Atom.keepAlive),
)
