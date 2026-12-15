import { afterAll, beforeEach, describe, expect, spyOn } from "bun:test"

import { QueryClient } from "@tanstack/react-query"
import { isNotFound } from "@tanstack/react-router"
import { Effect } from "effect"

import * as tables from "@/server/tables"
import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import { sharedLoaderContext } from "@/tests/route-loader-context"

import { Route } from "./admin.$section"

const { loader } = Route.options
// Without a loader function the loader calls resolve with undefined, so the tests fail.
const adminLoader = typeof loader === "function" ? loader : undefined

type LoaderContext = Parameters<NonNullable<typeof adminLoader>>[0]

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

function loadAdminTable(section: string, queryClient: QueryClient): Promise<unknown> {
  return Promise.resolve<unknown>(adminLoader?.(loaderContext(section, queryClient)))
}

describe("admin table loader", () => {
  beforeEach(() => {
    getAdminRows.mockReset()
    getAdminRows.mockRejectedValue(new Error("The rows are not under test."))
  })

  afterAll(() => {
    getAdminRows.mockRestore()
  })

  effectTest.each(["unknown", "users", "Posts"])(
    "treats the %s section as not found without a query",
    (section) =>
      Effect.gen(function* () {
        const queryClient = new QueryClient()
        const error = yield* rejection(loadAdminTable(section, queryClient))
        expect(isNotFound(error)).toBe(true)
        expect(queryClient.getQueryCache().getAll()).toEqual([])
      }),
  )

  effectTest("starts the row query for a known section", () =>
    Effect.gen(function* () {
      const queryClient = new QueryClient()
      const input = yield* Effect.promise(() => loadAdminTable("posts", queryClient))
      expect(input).toEqual({
        section: "posts",
        query: "",
        cursor: undefined,
        direction: "desc",
      })
      expect(queryClient.getQueryCache().getAll()).toHaveLength(1)
    }),
  )
})
