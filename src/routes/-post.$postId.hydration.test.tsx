import { describe, expect } from "bun:test"

import { sessionOptions } from "@better-auth-ui/core"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router"
import { Effect } from "effect"
import { renderToString } from "react-dom/server"

import { authClient } from "@/auth/client"
import type { PublicPostRead } from "@/db/public-read-model"
import { postQueryOptions } from "@/lib/queries/posts"
import { discussionQueryOptions } from "@/lib/queries/social"
import type { ModeratedPostTombstone } from "@/server/post-tombstone"
import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { Route } from "./post.$postId"

const post = {
  id: "post-id",
  type: "text",
  title: "A text post",
  textContent: "Hello",
  visibility: "public",
  publishedAt: utcDate("2026-11-01T12:00:00.000Z"),
  updatedAt: utcDate("2026-11-01T12:00:00.000Z"),
  author: {
    id: "author-id",
    username: "moss",
    normalizedUsername: "moss",
    name: "Moss",
    image: null,
    searchIndexable: true,
  },
  media: [],
  tags: [],
  viewCount: 0,
  commentCount: 0,
  heartCount: 0,
  structuredComments: [],
} satisfies PublicPostRead

const tombstone = {
  kind: "moderated",
  id: post.id,
  type: "images",
  title: "Weekend dump",
  moderationReason: "Spam links in every caption",
  hiddenAt: null,
  author: { name: "Moss", username: "moss", normalizedUsername: "moss" },
  viewer: "admin",
} satisfies ModeratedPostTombstone

function createRouteTree(loaderData: PostLoaderData) {
  const rootRoute = createRootRoute()
  // The detail component reads its params and search through the "/post/$postId" route ID.
  return rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/post/$postId",
      validateSearch: Route.options.validateSearch,
      loader: () => loaderData,
      component: Route.options.component,
    }),
  ])
}

type PostLoaderData = { kind: "post"; post: PublicPostRead } | ModeratedPostTombstone

const render = Effect.fnUntraced(function* (queryClient: QueryClient, loaderData: PostLoaderData) {
  const router = createRouter({
    routeTree: createRouteTree(loaderData),
    history: createMemoryHistory({ initialEntries: [`/post/${post.id}`] }),
    context: { queryClient },
  })
  yield* Effect.promise(() => router.load())
  return renderToString(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
})

function renderBeforeHydration(queryClient: QueryClient) {
  queryClient.setQueryData(postQueryOptions(post.id).queryKey, post)
  queryClient.setQueryData(discussionQueryOptions(post.id).queryKey, {
    pages: [{ comments: [], nextCursor: null }],
    pageParams: [undefined],
  })
  return render(queryClient, { kind: "post", post })
}

describe("post detail", () => {
  effectTest("renders the author's edit link only after hydration", () =>
    Effect.gen(function* () {
      // The server renders without a session. A session that the client already loaded must not
      // change the first render, or the post would not match the server HTML.
      const signedOut = yield* renderBeforeHydration(new QueryClient())
      const signedIn = new QueryClient()
      signedIn.setQueryData(sessionOptions(authClient).queryKey, {
        session: { id: "session-id", userId: post.author.id },
        user: { id: post.author.id, role: "user" },
      })

      expect(signedOut).toContain("A text post")
      expect(signedOut).not.toContain("/post/post-id/edit")
      const signedInHtml = yield* renderBeforeHydration(signedIn)
      expect(signedInHtml).toBe(signedOut)
    }),
  )

  effectTest("shows an administrator what was hidden and where to restore it", () =>
    Effect.gen(function* () {
      const html = yield* render(new QueryClient(), tombstone)

      expect(html).toContain("This post is hidden")
      expect(html).toContain("Weekend dump")
      expect(html).toContain("Spam links in every caption")
      expect(html).toContain("/admin/posts?q=Weekend+dump")
      expect(html).not.toContain("/post/post-id/edit")
    }),
  )

  effectTest("does not offer the owner a restore link", () =>
    Effect.gen(function* () {
      const html = yield* render(new QueryClient(), { ...tombstone, viewer: "owner" })

      expect(html).toContain("An administrator hid your post.")
      expect(html).not.toContain("/admin/posts")
    }),
  )
})
