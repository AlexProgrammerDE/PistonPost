import { Effect } from "effect"

import { runNodeTestPromise } from "../../src/tests/run-test-effect"
import { expect, test } from "./fixtures/production-hosts"

test("activates without push permission and only caches the offline fallback", ({
  page,
  context,
}) =>
  runNodeTestPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => page.goto("/posts/new"))
      yield* Effect.promise(() => page.evaluate(() => navigator.serviceWorker.ready))
      yield* Effect.promise(() =>
        expect
          .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
          .toBe(true),
      )
      const permission = yield* Effect.promise(() => page.evaluate(() => Notification.permission))
      expect(permission).not.toBe("granted")
      const cache = yield* Effect.promise(() =>
        page.evaluateHandle(() => caches.open("pistonpost-offline-v3")),
      )
      const requests = yield* Effect.promise(() =>
        cache.evaluateHandle((offline) => offline.keys()),
      )
      const paths = yield* Effect.promise(() =>
        requests.evaluate((cached) =>
          cached.map((request) => new URL(request.url).pathname).toSorted(),
        ),
      )
      expect(paths).toEqual(["/offline", "/offline.css", "/offline.js"])
      yield* Effect.promise(() => context.setOffline(true))
      yield* Effect.promise(() => page.goto("/posts/new"))
      yield* Effect.promise(() =>
        expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible(),
      )
      yield* Effect.promise(() => context.setOffline(false))
      yield* Effect.promise(() => page.getByRole("button", { name: "Try again" }).click())
      yield* Effect.promise(() =>
        expect(page.getByRole("heading", { name: "Make a post" })).toBeVisible(),
      )
    }),
  ))

test("receives a share locally and preserves its handoff through the sign-in link", ({ page }) =>
  runNodeTestPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => page.goto("/posts/new"))
      yield* Effect.promise(() => page.evaluate(() => navigator.serviceWorker.ready))
      yield* Effect.promise(() =>
        expect
          .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
          .toBe(true),
      )
      yield* Effect.promise(() =>
        page.evaluate(() => {
          const form = document.createElement("form")
          form.action = "/share"
          form.method = "POST"
          form.enctype = "multipart/form-data"
          const text = document.createElement("input")
          text.name = "text"
          text.value = "A locally staged share"
          function isPageParent(node: Node): node is ParentNode {
            return node.ownerDocument === form.ownerDocument && "append" in node
          }
          const textParent: Node = form
          if (isPageParent(textParent)) textParent.append(text)
          const formParent: Node = document.body
          if (isPageParent(formParent)) formParent.append(form)
          form.submit()
        }),
      )
      yield* Effect.promise(() => expect(page).toHaveURL(/\/posts\/new\?shareId=/u))
      const destination = new URL(page.url())
      const shareId = destination.searchParams.get("shareId")
      expect(shareId).not.toBeNull()
      yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
      const cookieChoice = page
        .getByRole("region", { name: "Analytics cookies" })
        .getByRole("button", { name: "Decline", exact: true })
      if (yield* Effect.promise(() => cookieChoice.isVisible()))
        yield* Effect.promise(() => cookieChoice.click())
      yield* Effect.promise(() =>
        page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }).click(),
      )
      yield* Effect.promise(() => expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=/u))
      expect(new URL(page.url()).searchParams.get("redirectTo")).toBe(
        destination.pathname + destination.search,
      )
    }),
  ))

test("rejects unsupported shared files", ({ page }) =>
  runNodeTestPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => page.goto("/posts/new"))
      yield* Effect.promise(() => page.evaluate(() => navigator.serviceWorker.ready))
      yield* Effect.promise(() =>
        expect
          .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
          .toBe(true),
      )
      yield* Effect.promise(() =>
        page.evaluate(() => {
          const form = document.createElement("form")
          form.action = "/share"
          form.method = "POST"
          form.enctype = "multipart/form-data"
          const input = document.createElement("input")
          input.type = "file"
          input.name = "files"
          const transfer = new DataTransfer()
          transfer.items.add(new File(["unsupported"], "file.svg", { type: "image/svg+xml" }))
          input.files = transfer.files
          function isPageParent(node: Node): node is ParentNode {
            return node.ownerDocument === form.ownerDocument && "append" in node
          }
          const inputParent: Node = form
          if (isPageParent(inputParent)) inputParent.append(input)
          const formParent: Node = document.body
          if (isPageParent(formParent)) formParent.append(form)
          form.submit()
        }),
      )
      yield* Effect.promise(() => expect(page).toHaveURL(/shareError=unavailable/u))
      yield* Effect.promise(() =>
        expect(page.getByText("The share could not be opened")).toBeVisible(),
      )
    }),
  ))
