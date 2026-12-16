import assert from "node:assert/strict"

import { AxeBuilder } from "@axe-core/playwright"
import { Effect } from "effect"

import { readTestBody } from "../../src/tests/read-test-body"
import { runNodeTestPromise } from "../../src/tests/run-test-effect"
import { expect, test } from "./fixtures/production-hosts"

test.describe("public reading experience", () => {
  test("renders the public feed at desktop and mobile widths", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() => page.goto("/"))

        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { level: 1, name: "Timeline" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("link", { name: "PistonPost home" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Legal" })).toBeVisible(),
        )

        const sidebar = page.getByRole("complementary", { name: "Application sidebar" })
        const brandLink = page.getByRole("link", { name: "PistonPost home" })
        const separatorInsets = yield* Effect.promise(() =>
          sidebar.evaluate((element) => {
            const panel = element.querySelector('[data-slot="sidebar-inner"]')
            if (!panel) return null

            const panelRect = panel.getBoundingClientRect()

            return Array.from(element.querySelectorAll('[data-sidebar="separator"]')).map(
              (separator) => {
                const separatorRect = separator.getBoundingClientRect()

                return {
                  left: separatorRect.left - panelRect.left,
                  right: panelRect.right - separatorRect.right,
                }
              },
            )
          }),
        )

        assert.ok(separatorInsets, "Sidebar panel is missing")
        expect(separatorInsets).toHaveLength(2)
        for (const inset of separatorInsets) {
          expect(Math.abs(inset.left)).toBeLessThan(0.5)
          expect(Math.abs(inset.right)).toBeLessThan(0.5)
        }
        yield* Effect.promise(() => expect(brandLink).toHaveCSS("padding-left", "0px"))
        yield* Effect.promise(() => expect(brandLink).toHaveCSS("padding-right", "0px"))

        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* Effect.promise(() => sidebar.getByRole("button", { name: "Toggle Sidebar" }).click())
        yield* Effect.promise(() =>
          expect(sidebar.locator('[data-sidebar="separator"]')).toHaveCount(2),
        )
        yield* Effect.promise(() =>
          expect(sidebar.locator('[data-sidebar="separator"]').last()).toBeHidden(),
        )

        yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
        yield* Effect.promise(() => page.reload())

        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { level: 1, name: "Timeline" })).toBeVisible(),
        )
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        // Posting stays one tap away on a phone without opening the navigation sheet.
        const headerPostLink = page
          .getByRole("banner")
          .getByRole("link", { name: "Post", exact: true })
        yield* Effect.promise(() => expect(headerPostLink).toHaveAttribute("href", "/posts/new"))
        expect(
          (yield* Effect.promise(() => headerPostLink.boundingBox()))?.height,
        ).toBeGreaterThanOrEqual(44)
        yield* Effect.promise(() => page.getByRole("button", { name: "Open navigation" }).click())
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("link", { name: "Post", exact: true })).toBeVisible(),
        )
        const fitsViewport = yield* Effect.promise(() =>
          page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        )
        expect(fitsViewport).toBe(true)
      }),
    ))

  test("has no automatically detectable accessibility violations", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() => page.goto("/"))
        const results = yield* Effect.promise(() => new AxeBuilder({ page }).analyze())

        expect(results.violations).toEqual([])
      }),
    ))

  test("exposes discovery controls without account routes", ({ request }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        const [robots, sitemap] = yield* Effect.all(
          [
            Effect.promise(() => request.get("/robots.txt")),
            Effect.promise(() => request.get("/sitemap.xml")),
          ],
          { concurrency: "unbounded" },
        )

        const robotsText = yield* readTestBody(() => robots.text())
        const sitemapText = yield* readTestBody(() => sitemap.text())
        expect(robotsText).toContain("Disallow: /")
        expect(sitemapText).not.toContain("/auth/")
        expect(sitemapText).not.toContain("/account/")
      }),
    ))
})
