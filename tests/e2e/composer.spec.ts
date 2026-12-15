import { AxeBuilder } from "@axe-core/playwright"
import { Effect } from "effect"

import { runNodeTestPromise } from "../../src/tests/run-test-effect"
import { expect, test } from "./fixtures/production-hosts"

test.describe("composer and media boundaries", () => {
  test("requires an account before exposing the composer", ({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* Effect.promise(() => page.goto("/posts/new"))

        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "Make a post" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(
            page.getByRole("note").getByText("Sign in to post", { exact: true }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(
            page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }),
          ).toBeVisible(),
        )
        const accessibility = yield* Effect.promise(() => new AxeBuilder({ page }).analyze())
        expect(accessibility.violations).toEqual([])
      }),
    ))

  test("rejects unsigned webhooks and unauthorized media", ({ request }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        const mediaId = "19c7ba79-47b2-4ff3-8bbf-d15af9b85219"
        const upload = yield* Effect.promise(() =>
          request.put(`/media/upload/${mediaId}`, {
            data: Buffer.from([0xff]),
            headers: {
              "Content-Type": "image/jpeg",
              Origin: "http://localhost:3000",
            },
          }),
        )
        expect(upload.status()).toBe(401)
        expect(upload.headers()["cache-control"]).toContain("no-store")

        const image = yield* Effect.promise(() => request.get(`/media/image/${mediaId}/feed`))
        expect(image.status()).toBe(404)

        const webhook = yield* Effect.promise(() =>
          request.post("/api/stream/webhook", {
            data: { uid: "untrusted" },
          }),
        )
        expect(webhook.status()).toBe(403)
      }),
    ))
})
