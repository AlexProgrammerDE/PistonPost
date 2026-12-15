import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { isNotFound } from "@tanstack/react-router"

import * as posts from "@/server/posts"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./tag.$tag"

const loader = Route.options.loader
if (typeof loader !== "function") throw new TypeError("The tag route must define a loader.")
const tagLoader = loader

type LoaderContext = Parameters<typeof tagLoader>[0]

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

function loadTag(tag: string, queryClient = new QueryClient()): unknown {
  return tagLoader(loaderContext(tag, queryClient))
}

async function rejection(promise: unknown) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("Expected the tag loader to reject.")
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

  test.each([
    ["too long", "a".repeat(65)],
    ["blank", "   "],
  ])("treats a %s tag as not found without a lookup", async (_case, tag) => {
    const queryClient = new QueryClient()
    expect(isNotFound(await rejection(loadTag(tag, queryClient)))).toBe(true)
    expect(queryClient.getQueryCache().getAll()).toEqual([])
    expect(getPublicTag).not.toHaveBeenCalled()
  })

  test("looks up a trimmed, lowercase tag and reports missing tags as not found", async () => {
    expect(isNotFound(await rejection(loadTag(" Meme ")))).toBe(true)
    expect(getPublicTag.mock.calls).toEqual([[{ data: { tag: "meme" } }]])
  })
})
