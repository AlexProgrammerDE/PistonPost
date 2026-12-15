import { afterAll, beforeEach, describe, expect, spyOn } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { isNotFound } from "@tanstack/react-router"
import { Effect } from "effect"

import * as posts from "@/server/posts"
import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./tag.$tag"

const { loader } = Route.options
// Without a loader function the loader calls resolve with undefined, so the tests fail.
const tagLoader = typeof loader === "function" ? loader : undefined

type LoaderContext = Parameters<NonNullable<typeof tagLoader>>[0]

const getPublicTag = spyOn(posts, "getPublicTag")
const getPublicFeed = spyOn(posts, "getPublicFeed")

/** The loader context the router passes, with a real query client. */
function loaderContext(tag: string, queryClient: QueryClient): LoaderContext {
  return {
    ...sharedLoaderContext(`/tag/${tag}`),
    params: { tag },
    deps: { cursor: undefined },
    context: { queryClient },
    // The loader does not wait for the root match.
    parentMatchPromise:
      Promise.withResolvers<Awaited<LoaderContext["parentMatchPromise"]>>().promise,
    route: Route,
  }
}

function loadTag(tag: string, queryClient = new QueryClient()): Promise<unknown> {
  return Promise.resolve<unknown>(tagLoader?.(loaderContext(tag, queryClient)))
}

describe("tag loader", () => {
  beforeEach(() => {
    getPublicTag.mockReset()
    getPublicTag.mockResolvedValue(null)
    getPublicFeed.mockReset()
    getPublicFeed.mockRejectedValue(new Error("The feed is not under test."))
  })

  afterAll(() => {
    getPublicTag.mockRestore()
    getPublicFeed.mockRestore()
  })

  effectTest.each([
    ["too long", "a".repeat(65)],
    ["blank", "   "],
  ] as const)("treats a %s tag as not found without a lookup", (_case, tag) =>
    Effect.gen(function* () {
      const queryClient = new QueryClient()
      const error = yield* rejection(loadTag(tag, queryClient))
      expect(isNotFound(error)).toBe(true)
      expect(queryClient.getQueryCache().getAll()).toEqual([])
      expect(getPublicTag).not.toHaveBeenCalled()
    }),
  )

  effectTest("looks up a trimmed, lowercase tag and reports missing tags as not found", () =>
    Effect.gen(function* () {
      const error = yield* rejection(loadTag(" Meme "))
      expect(isNotFound(error)).toBe(true)
      expect(getPublicTag.mock.calls).toEqual([[{ data: { tag: "meme" } }]])
    }),
  )
})
