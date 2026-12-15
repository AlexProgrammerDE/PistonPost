import { afterAll, beforeEach, describe, expect, spyOn } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { isNotFound } from "@tanstack/react-router"
import { Effect } from "effect"

import * as posts from "@/server/posts"
import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./post.$postId"

const { loader } = Route.options
// Without a loader function the loader calls resolve with undefined, so the tests fail.
const postLoader = typeof loader === "function" ? loader : undefined

type LoaderContext = Parameters<NonNullable<typeof postLoader>>[0]

const getPublishedPost = spyOn(posts, "getPublishedPost")
const getModeratedPost = spyOn(posts, "getModeratedPost")

/** The loader context the router passes, with a real query client. */
function loaderContext(postId: string, queryClient: QueryClient): LoaderContext {
  return {
    ...sharedLoaderContext(`/post/${postId}`),
    params: { postId },
    deps: {},
    context: { queryClient },
    // The loader does not wait for the root match.
    parentMatchPromise:
      Promise.withResolvers<Awaited<LoaderContext["parentMatchPromise"]>>().promise,
    route: Route,
  }
}

describe("post loader", () => {
  beforeEach(() => {
    getPublishedPost.mockReset()
    getPublishedPost.mockResolvedValue(null)
    getModeratedPost.mockReset()
    getModeratedPost.mockResolvedValue(null)
  })

  afterAll(() => {
    getPublishedPost.mockRestore()
    getModeratedPost.mockRestore()
  })

  effectTest.each([
    ["too long", "a".repeat(65)],
    ["blank", "   "],
  ] as const)("treats a %s post ID as not found without a lookup", (_case, postId) =>
    Effect.gen(function* () {
      const queryClient = new QueryClient()
      const error = yield* rejection(
        Promise.resolve<unknown>(postLoader?.(loaderContext(postId, queryClient))),
      )
      expect(isNotFound(error)).toBe(true)
      expect(queryClient.getQueryCache().getAll()).toEqual([])
      expect(getPublishedPost).not.toHaveBeenCalled()
      expect(getModeratedPost).not.toHaveBeenCalled()
    }),
  )
})
