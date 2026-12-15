import { afterAll, beforeEach, describe, expect, spyOn } from "bun:test"

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  isNotFound,
} from "@tanstack/react-router"
import { Effect } from "effect"
import { renderToString } from "react-dom/server"

import { profileQueryOptions } from "@/lib/queries/posts"
import * as posts from "@/server/posts"
import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./user.$username"

const { loader } = Route.options
// Without a loader function the loader calls resolve with undefined, so the tests fail.
const profileLoader = typeof loader === "function" ? loader : undefined

type LoaderContext = Parameters<NonNullable<typeof profileLoader>>[0]

const getPublicProfile = spyOn(posts, "getPublicProfile")
const getPublicFeed = spyOn(posts, "getPublicFeed")

/** The loader context the router passes, with a real query client. */
function loaderContext(username: string, queryClient: QueryClient): LoaderContext {
  return {
    ...sharedLoaderContext(`/user/${username}`),
    params: { username },
    deps: { cursor: undefined },
    context: { queryClient },
    // The loader does not wait for the root match.
    parentMatchPromise:
      Promise.withResolvers<Awaited<LoaderContext["parentMatchPromise"]>>().promise,
    route: Route,
  }
}

function loadProfile(username: string, queryClient = new QueryClient()): Promise<unknown> {
  return Promise.resolve<unknown>(profileLoader?.(loaderContext(username, queryClient)))
}

describe("profile loader", () => {
  beforeEach(() => {
    getPublicProfile.mockReset()
    getPublicProfile.mockResolvedValue(null)
    getPublicFeed.mockReset()
    getPublicFeed.mockRejectedValue(new Error("The feed is not under test."))
  })

  afterAll(() => {
    getPublicProfile.mockRestore()
    getPublicFeed.mockRestore()
  })

  effectTest.each([
    ["too long", "a".repeat(33)],
    ["blank", "   "],
  ] as const)("treats a %s username as not found without a lookup", (_case, username) =>
    Effect.gen(function* () {
      const queryClient = new QueryClient()
      const error = yield* rejection(loadProfile(username, queryClient))
      expect(isNotFound(error)).toBe(true)
      expect(queryClient.getQueryCache().getAll()).toEqual([])
      expect(getPublicProfile).not.toHaveBeenCalled()
    }),
  )

  effectTest(
    "looks up a trimmed, lowercase username and reports missing profiles as not found",
    () =>
      Effect.gen(function* () {
        const error = yield* rejection(loadProfile(" PistonMaster "))
        expect(isNotFound(error)).toBe(true)
        expect(getPublicProfile.mock.calls).toEqual([[{ data: { username: "pistonmaster" } }]])
      }),
  )
})

effectTest(
  "a profile that disappears after loading shows the missing page instead of stale content",
  () =>
    Effect.gen(function* () {
      const queryClient = new QueryClient()
      const root = createRootRoute()
      const route = createRoute({
        getParentRoute: () => root,
        path: "/user/$username",
        component: Route.options.component,
        validateSearch: Route.options.validateSearch,
      })
      const router = createRouter({
        routeTree: root.addChildren([route]),
        history: createMemoryHistory({ initialEntries: ["/user/Moss"] }),
        context: { queryClient },
      })
      yield* Effect.promise(() => router.load())
      queryClient.setQueryData(profileQueryOptions("moss").queryKey, null)
      const html = renderToString(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      )
      expect(html).toContain("<h1>Page not found</h1>")
      expect(html).toContain("Back to latest posts")
    }),
)
