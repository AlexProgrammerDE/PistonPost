import { Effect } from "effect"

import { readTestBody } from "../../src/tests/read-test-body"
import { runNodeTestPromise } from "../../src/tests/run-test-effect"
import { expect, test } from "./fixtures/production-hosts"

test("serves complete public metadata and discovery documents", ({ page, request }) =>
  runNodeTestPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => page.goto("/"))

      yield* Effect.promise(() => expect(page).toHaveTitle("PistonPost"))
      yield* Effect.promise(() =>
        expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
          "href",
          "https://post.pistonmaster.net/",
        ),
      )
      yield* Effect.promise(() =>
        expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
          "content",
          "https://post.pistonmaster.net/og-default.png",
        ),
      )
      yield* Effect.promise(() =>
        expect(page.locator('meta[name="twitter:creator"]')).toHaveCount(0),
      )
      yield* Effect.promise(() =>
        expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
          "content",
          "summary_large_image",
        ),
      )
      yield* Effect.promise(() =>
        expect(page.locator('meta[name="robots"]')).toHaveAttribute(
          "content",
          "index, follow, max-image-preview:large, max-video-preview:-1, max-snippet:-1",
        ),
      )
      const structuredData = yield* Effect.promise(() =>
        page.locator('script[type="application/ld+json"]').textContent(),
      )
      expect(structuredData).toContain('"@type":"WebSite"')

      const image = yield* Effect.promise(() => request.get("/og-default.png"))
      expect(image.ok()).toBe(true)
      expect(image.headers()["content-type"]).toBe("image/png")

      const robots = yield* Effect.promise(() => request.get("/robots.txt"))
      const robotsText = yield* readTestBody(() => robots.text())
      expect(robotsText).toBe("User-agent: *\nDisallow: /\n")

      const sitemap = yield* Effect.promise(() => request.get("/sitemap.xml"))
      expect(sitemap.headers()["content-type"]).toContain("application/xml")
      const sitemapText = yield* readTestBody(() => sitemap.text())
      expect(sitemapText).toContain("<loc>http://localhost:3000/sitemaps/static/1</loc>")
    }),
  ))
