import type { LoaderFnContext } from "@tanstack/react-router"
import { Effect } from "effect"

import { runTestPromise } from "@/tests/run-test-effect"

type SharedLoaderContext = Pick<
  LoaderFnContext,
  "abortController" | "preload" | "cause" | "location" | "navigate"
> & { parentMatchPromise: Promise<never> }

/** The route-independent fields of the context that the router passes to a loader on entry. */
export function sharedLoaderContext(pathname: string): SharedLoaderContext {
  return {
    parentMatchPromise: runTestPromise(Effect.never),
    abortController: new AbortController(),
    preload: false,
    cause: "enter",
    location: {
      href: pathname,
      publicHref: pathname,
      pathname,
      search: {},
      searchStr: "",
      hash: "",
      state: { __TSR_index: 0 },
      external: false,
    },
    // oxlint-disable-next-line typescript/no-deprecated -- LoaderFnContext still requires the deprecated `navigate` field.
    navigate: () => undefined,
  }
}
