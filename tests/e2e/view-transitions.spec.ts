import type { Page } from "@playwright/test"
import { Effect } from "effect"

import { runNodeTestPromise } from "../../src/tests/run-test-effect"
import { expect, test } from "./fixtures/production-hosts"

type TransitionOptions = {
  readonly types?: readonly string[]
  readonly update: () => Promise<void> | void
}

function trackViewTransitions(page: Page) {
  return page.addInitScript(() => {
    const startViewTransition = document.startViewTransition.bind(document)
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: (options: TransitionOptions | (() => Promise<void> | void)) => {
        const update = typeof options === "function" ? options : options.update
        const types = typeof options === "function" ? [] : (options.types ?? [])
        const root = document.documentElement
        const calls = Number(root.dataset["viewTransitionCalls"] ?? "0") + 1

        root.dataset["viewTransitionCalls"] = String(calls)
        root.dataset["viewTransitionTypes"] = types.join(" ")

        return startViewTransition({ update, types: [...types] })
      },
    })
  })
}

test.describe("route view transitions", () => {
  test("labels forward and browser-back navigation", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() => trackViewTransitions(page))
        yield* Effect.promise(() => page.goto("/privacy"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())

        yield* Effect.promise(() => page.getByRole("link", { name: "Terms", exact: true }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/terms$/u))
        yield* Effect.promise(() =>
          expect(page.locator("html")).toHaveAttribute(
            "data-view-transition-types",
            "page-forward",
          ),
        )

        // Let the forward animation finish before Back starts a second transition.
        yield* Effect.promise(() =>
          page.locator("html:active-view-transition").waitFor({ state: "detached" }),
        )
        yield* Effect.promise(() => page.goBack())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/privacy$/u))
        yield* Effect.promise(() =>
          expect(page.locator("html")).toHaveAttribute("data-view-transition-types", "page-back"),
        )
      }),
    ))

  test("does not start route transitions with reduced motion", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() => page.emulateMedia({ reducedMotion: "reduce" }))
        yield* Effect.promise(() => trackViewTransitions(page))
        yield* Effect.promise(() => page.goto("/privacy"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())

        yield* Effect.promise(() => page.getByRole("link", { name: "Terms", exact: true }).click())

        yield* Effect.promise(() => expect(page).toHaveURL(/\/terms$/u))
        yield* Effect.promise(() =>
          expect(page.locator("html")).not.toHaveAttribute("data-view-transition-calls"),
        )
      }),
    ))
})
