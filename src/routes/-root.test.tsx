import { describe, expect, test } from "bun:test"

import { QueryClient } from "@tanstack/react-query"

import { Route } from "./__root"

type HeadContext = Parameters<NonNullable<typeof Route.options.head>>[0]

/** The head context the router passes for the root match. */
function headContext(notFound: boolean): HeadContext {
  const match: HeadContext["match"] = {
    id: "__root__",
    routeId: "__root__",
    fullPath: "/",
    index: 0,
    pathname: "/",
    params: {},
    _strictParams: {},
    status: notFound ? "notFound" : "success",
    isFetching: false,
    error: undefined,
    paramsError: undefined,
    searchError: undefined,
    updatedAt: 0,
    context: { queryClient: new QueryClient() },
    search: {},
    _strictSearch: {},
    abortController: new AbortController(),
    cause: "enter",
    loaderDeps: {},
    preload: false,
    invalid: false,
    _notFound: notFound,
    staticData: {},
  }
  return { match, matches: [match], params: {} }
}

function rootHead(notFound: boolean) {
  const head = Route.options.head
  if (!head) throw new Error("The root route must define head metadata.")
  return head(headContext(notFound))
}

type HeadMeta = NonNullable<NonNullable<Awaited<ReturnType<typeof rootHead>>>["meta"]>

function metaContent(meta: HeadMeta, name: string) {
  return meta.find((entry) => entry?.name === name)?.content
}

describe("root head", () => {
  test("titles unknown pages as not found and keeps them out of search results", async () => {
    const { meta = [] } = await rootHead(true)

    expect(meta.find((entry) => entry?.title)?.title).toBe("Page not found · PistonPost")
    expect(metaContent(meta, "robots")).toBe("noindex, nofollow")
  })

  test("leaves indexing to child routes for found pages", async () => {
    const { meta = [] } = await rootHead(false)

    expect(meta.find((entry) => entry?.title)?.title).toBe("PistonPost")
    expect(metaContent(meta, "robots")).toBeUndefined()
  })
})
