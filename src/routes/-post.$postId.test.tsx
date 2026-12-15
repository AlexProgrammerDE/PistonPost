import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { isNotFound } from "@tanstack/react-router"

import * as posts from "@/server/posts"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./post.$postId"

const loader = Route.options.loader
if (typeof loader !== "function") throw new TypeError("The post route must define a loader.")
const postLoader = loader

type LoaderContext = Parameters<typeof postLoader>[0]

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

async function rejection(promise: unknown) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("Expected the post loader to reject.")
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

  test.each([
    ["too long", "a".repeat(65)],
    ["blank", "   "],
  ])("treats a %s post ID as not found without a lookup", async (_case, postId) => {
    const queryClient = new QueryClient()
    const error = await rejection(postLoader(loaderContext(postId, queryClient)))
    expect(isNotFound(error)).toBe(true)
    expect(queryClient.getQueryCache().getAll()).toEqual([])
    expect(getPublishedPost).not.toHaveBeenCalled()
    expect(getModeratedPost).not.toHaveBeenCalled()
  })
})
