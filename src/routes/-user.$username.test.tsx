import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { isNotFound } from "@tanstack/react-router"

import * as posts from "@/server/posts"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./user.$username"

const loader = Route.options.loader
if (typeof loader !== "function") throw new TypeError("The profile route must define a loader.")
const profileLoader = loader

type LoaderContext = Parameters<typeof profileLoader>[0]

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

function loadProfile(username: string, queryClient = new QueryClient()): unknown {
  return profileLoader(loaderContext(username, queryClient))
}

async function rejection(promise: unknown) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("Expected the profile loader to reject.")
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

  test.each([
    ["too long", "a".repeat(33)],
    ["blank", "   "],
  ])("treats a %s username as not found without a lookup", async (_case, username) => {
    const queryClient = new QueryClient()
    expect(isNotFound(await rejection(loadProfile(username, queryClient)))).toBe(true)
    expect(queryClient.getQueryCache().getAll()).toEqual([])
    expect(getPublicProfile).not.toHaveBeenCalled()
  })

  test("looks up a trimmed, lowercase username and reports missing profiles as not found", async () => {
    expect(isNotFound(await rejection(loadProfile(" PistonMaster ")))).toBe(true)
    expect(getPublicProfile.mock.calls).toEqual([[{ data: { username: "pistonmaster" } }]])
  })
})
