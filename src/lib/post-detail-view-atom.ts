import type { QueryClient } from "@tanstack/react-query"
import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"
import { postQueryOptions } from "@/lib/queries/posts"
import { trackPostViews } from "@/server/posts"

class PostViewTrackingError extends Schema.TaggedError<
  PostViewTrackingError,
  { readonly brand: unique symbol }
>()("PostViewTrackingError", { cause: Schema.Unknown }) {}

const trackDetailView = Effect.fn("PostDetail.trackView")(function* ({
  postId,
  queryClient,
}: {
  readonly postId: string
  readonly queryClient: QueryClient
}) {
  const { views } = yield* Effect.tryPromise({
    try: () => trackPostViews({ data: { postIds: [postId], surface: "detail" } }),
    catch: (cause) => PostViewTrackingError.make({ cause }),
  })
  const trackedView = views.find((view) => view.postId === postId)
  if (!trackedView) return
  queryClient.setQueryData(postQueryOptions(postId).queryKey, (current) =>
    current && current.viewCount < trackedView.viewCount
      ? { ...current, viewCount: trackedView.viewCount }
      : current,
  )
})

/**
 * Counts one detail view and shows the new count. A failed count changes nothing on the page.
 * Each view runs on its own, and it finishes after the page closes.
 */
export const trackPostDetailViewAtom = appRuntime
  .fn(
    (input: { readonly postId: string; readonly queryClient: QueryClient }) =>
      trackDetailView(input).pipe(
        Effect.catchTag("PostViewTrackingError", () =>
          Effect.logDebug("Post view tracking failed"),
        ),
      ),
    { concurrent: true },
  )
  .pipe(Atom.keepAlive)
