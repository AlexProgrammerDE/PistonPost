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
    const nativeCssSupports = CSS.supports.bind(CSS)
    Object.defineProperty(CSS, "supports", {
      configurable: true,
      value: (condition: string, value?: string) =>
        condition.includes(":active-view-transition-type(") ||
        (value === undefined ? nativeCssSupports(condition) : nativeCssSupports(condition, value)),
    })

    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: (options: TransitionOptions | (() => Promise<void> | void)) => {
        const update = typeof options === "function" ? options : options.update
        const types = typeof options === "function" ? [] : (options.types ?? [])
        const root = document.documentElement
        const calls = Number(root.dataset["viewTransitionCalls"] ?? "0") + 1

        root.dataset["viewTransitionCalls"] = String(calls)
        root.dataset["viewTransitionTypes"] = types.join(" ")

        // The browser invokes the update in a microtask, even for a synchronous callback.
        const pending = Promise.withResolvers<Awaited<ReturnType<TransitionOptions["update"]>>>()
        queueMicrotask(() => {
          pending.resolve(Promise.try(update))
        })
        const updateCallbackDone = pending.promise
        return {
          ready: Promise.resolve(),
          updateCallbackDone,
          finished: updateCallbackDone,
          skipTransition() {},
        }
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
