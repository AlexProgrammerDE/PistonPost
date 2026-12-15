import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { isNotFound } from "@tanstack/react-router"

import * as tables from "@/server/tables"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./admin.$section"

const loader = Route.options.loader
if (typeof loader !== "function") throw new TypeError("The admin table route must define a loader.")
const adminLoader = loader

type LoaderContext = Parameters<typeof adminLoader>[0]

const getAdminRows = spyOn(tables, "getAdminRows")

const defaultSearch = {
  q: "",
  sort: "createdAt",
  direction: "desc",
  cursor: "",
  trail: "",
  hidden: "",
} satisfies LoaderContext["deps"]

/** The loader context the router passes, with a real query client. */
function loaderContext(section: string, queryClient: QueryClient): LoaderContext {
  return {
    ...sharedLoaderContext(`/admin/${section}`),
    params: { section },
    deps: defaultSearch,
    context: { queryClient },
    // The loader does not wait for the parent match.
    parentMatchPromise:
      Promise.withResolvers<Awaited<LoaderContext["parentMatchPromise"]>>().promise,
    route: Route,
  }
}

function thrown(run: () => unknown) {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error("Expected the admin table loader to throw.")
}

describe("admin table loader", () => {
  beforeEach(() => {
    getAdminRows.mockReset()
    getAdminRows.mockRejectedValue(new Error("The rows are not under test."))
  })

  afterAll(() => {
    getAdminRows.mockRestore()
  })

  test.each(["unknown", "users", "Posts"])(
    "treats the %s section as not found without a query",
    (section) => {
      const queryClient = new QueryClient()
      expect(isNotFound(thrown(() => adminLoader(loaderContext(section, queryClient))))).toBe(true)
      expect(queryClient.getQueryCache().getAll()).toEqual([])
    },
  )

  test("starts the row query for a known section", () => {
    const queryClient = new QueryClient()
    expect(adminLoader(loaderContext("posts", queryClient))).toEqual({
      section: "posts",
      query: "",
      cursor: undefined,
      direction: "desc",
    })
    expect(queryClient.getQueryCache().getAll()).toHaveLength(1)
  })
})
