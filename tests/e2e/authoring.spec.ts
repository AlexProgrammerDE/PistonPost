import assert from "node:assert/strict"

import { AxeBuilder } from "@axe-core/playwright"
import type { BrowserContext, Dialog, Page } from "@playwright/test"
import { Clock, Config, Effect, FileSystem, Option, Path } from "effect"

import { generateN } from "../../src/lib/generate-n"
import { readTestBody } from "../../src/tests/read-test-body"
import { runNodeTestPromise } from "../../src/tests/run-test-effect"
import { expect, test } from "./fixtures/production-hosts"

const CAPTCHA_TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX"
const TEST_PASSWORD = "PistonPost-Test-2026!"
let testSessionSequence = 0
const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
)

// Miniflare writes local email under the operating system's temporary directory, which Node
// reads from these variables in this order.
const temporaryDirectory = Config.String("TMPDIR").pipe(
  Config.orElse(() => Config.String("TMP")),
  Config.orElse(() => Config.String("TEMP")),
  Config.withDefault("/tmp"),
  Config.map((directory) => (directory.length > 1 ? directory.replace(/\/$/u, "") : directory)),
)

const verificationCodeSince = Effect.fnUntraced(function* (startedAt: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const temporary = yield* temporaryDirectory
  const temporaryEntries = yield* fs.readDirectoryEntries(temporary)
  const groups = yield* Effect.forEach(
    temporaryEntries.filter(
      (entry) => entry.type === "Directory" && entry.name.startsWith("miniflare-"),
    ),
    (entry) => {
      const emailDirectory = path.join(temporary, entry.name, "email", "email-text")
      return fs.readDirectoryEntries(emailDirectory).pipe(
        Effect.orElseSucceed(() => []),
        Effect.flatMap((emailFiles) =>
          Effect.forEach(
            emailFiles.filter(
              (emailFile) => emailFile.type === "File" && emailFile.name.endsWith(".txt"),
            ),
            (emailFile) =>
              Effect.gen(function* () {
                const emailPath = path.join(emailDirectory, emailFile.name)
                const metadata = yield* fs.stat(emailPath)
                const modifiedAt = Option.match(metadata.mtime, {
                  onNone: () => 0,
                  onSome: (mtime) => mtime.getTime(),
                })
                if (modifiedAt < startedAt) return null
                const content = yield* fs.readFileString(emailPath)
                return { modifiedAt, content }
              }),
            { concurrency: "unbounded" },
          ),
        ),
      )
    },
    { concurrency: "unbounded" },
  )
  const messages = groups.flatMap((group) => group.filter((message) => message !== null))

  for (const message of messages.toSorted((left, right) => right.modifiedAt - left.modifiedAt)) {
    const match = /\b\d{6}\b/u.exec(message.content)
    if (match) return match[0]
  }
  return null
})

// Each session gets its own client address, so the auth rate limits of one test do not reach the
// next. The offset keeps runs that start at different times apart.
let testClientAddressOffset: number | undefined

const createVerifiedSession = Effect.fnUntraced(function* (context: BrowserContext) {
  const now = yield* Clock.currentTimeMillis
  testClientAddressOffset ??= now % 254
  const stamp = now.toString()
  const email = `author-${stamp}@example.com`
  const username = `moss_${stamp}`
  const clientAddressOctet = ((testClientAddressOffset + testSessionSequence++) % 254) + 1
  const clientAddress = `192.0.2.${String(clientAddressOctet)}`
  const authHeaders = {
    Origin: "http://localhost:3000",
    "cf-connecting-ip": clientAddress,
    "x-captcha-response": CAPTCHA_TEST_TOKEN,
  }
  const startedAt = now - 1000
  const signUp = yield* Effect.promise(() =>
    context.request.post("/api/auth/sign-up/email", {
      headers: authHeaders,
      data: {
        email,
        password: TEST_PASSWORD,
        name: "Moss",
        username,
      },
    }),
  )
  expect(signUp.status()).toBe(200)

  // The poll callback writes here. A property keeps TypeScript from narrowing it to null.
  const latest: { code: string | null } = { code: null }
  yield* Effect.promise(() =>
    expect
      .poll(() =>
        runNodeTestPromise(
          verificationCodeSince(startedAt).pipe(
            Effect.map((code) => {
              latest.code = code
              return code
            }),
          ),
        ),
      )
      .not.toBeNull(),
  )
  const verificationCode = latest.code
  if (!verificationCode) {
    assert.fail("The local verification email was not written.")
  }

  const verification = yield* Effect.promise(() =>
    context.request.post("/api/auth/email-otp/verify-email", {
      headers: {
        Origin: "http://localhost:3000",
        "cf-connecting-ip": clientAddress,
      },
      data: { email, otp: verificationCode },
    }),
  )
  expect(verification.status()).toBeLessThan(400)

  const session = yield* Effect.promise(() =>
    context.request.get("/api/auth/get-session", {
      headers: { "cf-connecting-ip": clientAddress },
    }),
  )
  expect(session.status()).toBe(200)
  const sessionBody: unknown = yield* readTestBody(() => session.json())
  expect(sessionBody).toMatchObject({ user: { email, emailVerified: true } })
  yield* Effect.promise(() =>
    context.route("http://localhost:3000/**", (route) =>
      route.continue({
        headers: { ...route.request().headers(), "cf-connecting-ip": clientAddress },
      }),
    ),
  )
  return { username }
})

const selectFormat = Effect.fnUntraced(function* (page: Page, format: "Text" | "Images" | "Video") {
  yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
  yield* Effect.promise(() => page.getByRole("radio", { name: format, exact: true }).check())
})

const fillPost = Effect.fnUntraced(function* (page: Page, title: string, tag: string) {
  yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
  yield* Effect.promise(() => page.getByLabel("Title").fill(title))
  const tags = page.getByLabel("Tags")
  yield* Effect.promise(() => tags.fill(tag))
  yield* Effect.promise(() => tags.press("Enter"))
})

function waitForUserUpdate(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/auth/update-user") && response.request().method() === "POST",
  )
}

test.describe.serial("authenticated authoring", () => {
  // The consent banner sits over the bottom corner, where it covers buttons such as "Post it".
  test.beforeEach(({ page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        const banner = page.getByRole("region", { name: "Analytics cookies" })
        yield* Effect.promise(() =>
          page.addLocatorHandler(banner, () =>
            banner.getByRole("button", { name: "Decline", exact: true }).click(),
          ),
        )
      }),
    ),
  )

  test("recovers a local text draft and clears it when the account signs out", ({
    context,
    page,
  }, testInfo) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        test.setTimeout(60_000)
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* fillPost(page, "Something worth sharing", "notes")
        const textContent =
          "A few pictures, a passing thought, or something that made you laugh. Put it here."
        yield* Effect.promise(() =>
          page.getByRole("textbox", { name: "Text", exact: true }).fill(textContent),
        )
        yield* Effect.promise(() =>
          expect
            .poll(() => page.evaluate(() => localStorage.getItem("pistonpost.composer-draft.v1")))
            .toContain(textContent),
        )
        page.on("dialog", (dialog) => void dialog.accept())
        yield* Effect.promise(() => page.reload())
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* Effect.promise(() =>
          page.getByRole("button", { name: "Restore draft", exact: true }).click(),
        )
        yield* Effect.promise(() =>
          expect(page.getByLabel("Title", { exact: true })).toHaveValue("Something worth sharing"),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("textbox", { name: "Text", exact: true })).toHaveValue(textContent),
        )
        yield* Effect.promise(() => page.setViewportSize({ width: 1366, height: 900 }))
        yield* Effect.promise(() =>
          expect(page.getByRole("status", { name: "Loading account menu" })).toBeHidden(),
        )
        yield* Effect.promise(() =>
          page.screenshot({
            path: testInfo.outputPath("composer-desktop.png"),
            animations: "disabled",
          }),
        )
        yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
        yield* Effect.promise(() =>
          page.screenshot({
            path: testInfo.outputPath("composer-mobile.png"),
            animations: "disabled",
          }),
        )
        const signOut = yield* Effect.promise(() =>
          context.request.post("/api/auth/sign-out", {
            data: {},
            headers: { Origin: "http://localhost:3000" },
          }),
        )
        expect(signOut.ok()).toBe(true)
        yield* Effect.promise(() => page.reload())
        yield* Effect.promise(() =>
          expect(
            page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect
            .poll(() => page.evaluate(() => localStorage.getItem("pistonpost.composer-draft.v1")))
            .toBeNull(),
        )
      }),
    ))

  test("imports a shared image only after confirmation and keeps it off the server", ({
    context,
    page,
  }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* Effect.promise(() =>
          expect
            .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
            .toBe(true),
        )
        const writes: string[] = []
        page.on("request", (request) => {
          const url = new URL(request.url())
          if (
            request.method() !== "GET" &&
            (url.pathname.startsWith("/_serverFn/") || url.pathname.startsWith("/media/"))
          )
            writes.push(url.pathname)
        })
        yield* Effect.promise(() =>
          page.evaluate(
            (bytes) => {
              const form = document.createElement("form")
              form.action = "/share"
              form.method = "POST"
              form.enctype = "multipart/form-data"
              const input = document.createElement("input")
              input.type = "file"
              input.name = "files"
              const transfer = new DataTransfer()
              transfer.items.add(
                new File([new Uint8Array(bytes)], "shared.png", { type: "image/png" }),
              )
              input.files = transfer.files
              function isPageParent(node: Node): node is ParentNode {
                return node.ownerDocument === form.ownerDocument && "append" in node
              }
              const inputParent: Node = form
              if (isPageParent(inputParent)) inputParent.append(input)
              const formParent: Node = document.body
              if (isPageParent(formParent)) formParent.append(form)
              form.submit()
            },
            [...VALID_PNG],
          ),
        )
        yield* Effect.promise(() => expect(page).toHaveURL(/shareId=/u))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "View shared.png full size" })).toHaveCount(0),
        )
        yield* Effect.promise(() =>
          page.getByRole("button", { name: "Add to post", exact: true }).click(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "View shared.png full size" })).toBeVisible({
            timeout: 30_000,
          }),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "Add to post", exact: true })).toHaveCount(0),
        )
        expect(writes).toEqual([])
        page.on("dialog", (dialog) => void dialog.accept())
        yield* Effect.promise(() => page.reload())
        yield* Effect.promise(() =>
          expect(page.getByText("This share is no longer available")).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "View shared.png full size" })).toHaveCount(0),
        )
      }),
    ))

  test("autosaves optional notification switches while required categories stay on", ({
    context,
    page,
  }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/settings/notifications"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())

        const preferences = page.getByRole("table", { name: "Notification preferences" })
        const comments = preferences.getByRole("switch", { name: "Comments by email" })
        const replies = preferences.getByRole("switch", { name: "Replies by email" })
        const productUpdates = preferences.getByRole("switch", { name: "Product updates by email" })
        const pushComments = preferences.getByRole("switch", {
          name: "Comments by push notification",
        })
        const security = preferences.getByRole("row", { name: /^Security /u })
        const moderation = preferences.getByRole("row", { name: /^Moderation /u })
        const securityEmail = security.getByRole("switch", {
          name: "Security emails are required and always on",
        })
        const securityPush = security.getByRole("switch", {
          name: "Security push notifications are required and always on",
        })
        const moderationEmail = moderation.getByRole("switch", {
          name: "Moderation emails are required and always on",
        })
        const moderationPush = moderation.getByRole("switch", {
          name: "Moderation push notifications are required and always on",
        })

        yield* Effect.promise(() => expect(comments).toBeChecked())
        yield* Effect.promise(() => expect(replies).toBeChecked())
        yield* Effect.promise(() => expect(productUpdates).not.toBeChecked())
        yield* Effect.promise(() => expect(pushComments).toBeChecked())
        yield* Effect.promise(() => expect(securityEmail).toBeChecked())
        yield* Effect.promise(() => expect(securityEmail).toBeDisabled())
        yield* Effect.promise(() => expect(securityPush).toBeChecked())
        yield* Effect.promise(() => expect(securityPush).toBeDisabled())
        yield* Effect.promise(() => expect(moderationEmail).toBeChecked())
        yield* Effect.promise(() => expect(moderationEmail).toBeDisabled())
        yield* Effect.promise(() => expect(moderationPush).toBeChecked())
        yield* Effect.promise(() => expect(moderationPush).toBeDisabled())
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "Save preferences" })).toHaveCount(0),
        )

        yield* Effect.promise(() => comments.click())
        yield* Effect.promise(() =>
          expect(comments.locator("xpath=..").getByRole("status")).toHaveText("Saved"),
        )
        yield* Effect.promise(() => productUpdates.click())
        yield* Effect.promise(() =>
          expect(productUpdates.locator("xpath=..").getByRole("status")).toHaveText("Saved"),
        )
        yield* Effect.promise(() => pushComments.click())
        yield* Effect.promise(() =>
          expect(pushComments.locator("xpath=..").getByRole("status")).toHaveText("Saved"),
        )

        yield* Effect.promise(() => page.reload())
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* Effect.promise(() =>
          expect(page.getByRole("switch", { name: "Comments by email" })).not.toBeChecked(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("switch", { name: "Replies by email" })).toBeChecked(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("switch", { name: "Product updates by email" })).toBeChecked(),
        )
        yield* Effect.promise(() =>
          expect(
            page.getByRole("switch", { name: "Comments by push notification" }),
          ).not.toBeChecked(),
        )
      }),
    ))

  test("uploads, serves, and deletes a managed avatar", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        const { username } = yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/settings/profile"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())

        const fileChooserPromise = page.waitForEvent("filechooser")
        yield* Effect.promise(() => page.getByRole("button", { name: "Change avatar" }).click())
        yield* Effect.promise(() => page.getByRole("menuitem", { name: "Upload avatar" }).click())
        const fileChooser = yield* Effect.promise(() => fileChooserPromise)
        const avatarUpdatePromise = waitForUserUpdate(page)
        yield* Effect.promise(() =>
          fileChooser.setFiles({
            name: "moss-avatar.png",
            mimeType: "image/png",
            buffer: VALID_PNG,
          }),
        )
        expect((yield* Effect.promise(() => avatarUpdatePromise)).status()).toBe(200)
        yield* Effect.promise(() => page.reload())
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())

        const avatar = page.getByRole("img", { name: username }).first()
        yield* Effect.promise(() =>
          expect(avatar).toHaveAttribute("src", /\/media\/image\/[^/]+\/avatar\?v=\d+/u),
        )
        const avatarSource = yield* Effect.promise(() => avatar.getAttribute("src"))
        expect(avatarSource).not.toBeNull()
        assert.ok(avatarSource, "The managed avatar URL was not rendered.")

        const avatarUrl = new URL(avatarSource, page.url())
        avatarUrl.searchParams.set("width", "96")
        const avatarResponse = yield* Effect.promise(() =>
          context.request.get(avatarUrl.toString()),
        )
        expect(avatarResponse.status()).toBe(200)
        expect(avatarResponse.headers()["content-type"]).toContain("image/webp")

        yield* Effect.promise(() => page.route("**/media/image/**", (route) => route.abort()))
        yield* Effect.promise(() => page.goto(`/user/${username}`))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        const profileAvatar = page.locator('header [data-slot="avatar"]')
        const profileImage = profileAvatar.locator('[data-slot="avatar-image"]')
        const fallback = profileAvatar.locator('[data-slot="avatar-fallback"]')
        yield* Effect.promise(() => expect(profileImage).toHaveAttribute("data-error", ""))
        // "Moss" is one word, so its initials are one letter.
        yield* Effect.promise(() => expect(fallback).toHaveText("M"))
        const avatarBox = yield* Effect.promise(() => profileAvatar.boundingBox())
        const fallbackBox = yield* Effect.promise(() => fallback.boundingBox())
        expect(fallbackBox).toEqual(avatarBox)
        yield* Effect.promise(() => page.unroute("**/media/image/**"))

        yield* Effect.promise(() => page.goto("/settings/profile"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* Effect.promise(() => page.getByRole("button", { name: "Change avatar" }).click())
        const avatarDeletePromise = waitForUserUpdate(page)
        yield* Effect.promise(() => page.getByRole("menuitem", { name: "Delete avatar" }).click())
        expect((yield* Effect.promise(() => avatarDeletePromise)).status()).toBe(200)
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runNodeTestPromise(
                  Effect.promise(() => context.request.get(avatarSource)).pipe(
                    Effect.map((response) => response.status()),
                  ),
                ),
              { timeout: 15_000 },
            )
            .toBe(404),
        )
      }),
    ))

  test("focuses each invalid field and keeps the draft until one successful post", ({
    context,
    page,
  }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        const submit = page.getByRole("button", { name: "Post it" })
        const title = page.getByLabel("Title", { exact: true })
        const text = page.getByRole("textbox", { name: "Text", exact: true })
        yield* Effect.promise(() => submit.click())
        yield* Effect.promise(() => expect(title).toBeFocused())
        yield* Effect.promise(() =>
          expect(page.getByText("Add a title.", { exact: true })).toBeVisible(),
        )
        yield* Effect.promise(() => title.fill("A short update"))
        yield* Effect.promise(() => submit.click())
        yield* Effect.promise(() => expect(text).toBeFocused())
        yield* Effect.promise(() => page.getByRole("tab", { name: "Preview" }).click())
        yield* Effect.promise(() => expect(text).toBeHidden())
        yield* Effect.promise(() => submit.click())
        yield* Effect.promise(() => expect(text).toBeFocused())
        yield* Effect.promise(() => text.fill("Still here after the correction."))
        yield* Effect.promise(() => submit.click())
        const tags = page.getByLabel("Tags (required)", { exact: true })
        yield* Effect.promise(() => expect(tags).toBeFocused())
        yield* Effect.promise(() => expect(tags).toHaveAttribute("aria-required", "true"))
        yield* Effect.promise(() => expect(title).toHaveValue("A short update"))
        yield* Effect.promise(() => expect(text).toHaveValue("Still here after the correction."))
        yield* Effect.promise(() => tags.fill("update"))
        yield* Effect.promise(() => tags.press("Enter"))
        yield* Effect.promise(() => expect(tags).toHaveAttribute("aria-required", "false"))
        yield* Effect.promise(() => submit.click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "A short update" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByText("Still here after the correction.", { exact: true })).toBeVisible(),
        )
      }),
    ))

  test.describe("touch authoring", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

    test("adds the required tag without a keyboard and publishes", ({ context, page }) =>
      runNodeTestPromise(
        Effect.gen(function* () {
          yield* createVerifiedSession(context)
          yield* Effect.promise(() => page.goto("/posts/new"))
          yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
          const tags = page.getByLabel("Tags (required)", { exact: true })
          yield* Effect.promise(() => expect(tags).toBeVisible())
          yield* Effect.promise(() =>
            page.getByLabel("Title", { exact: true }).fill("Touch update"),
          )
          yield* Effect.promise(() =>
            page.getByRole("textbox", { name: "Text", exact: true }).fill("Posted from a phone."),
          )
          const submit = page.getByRole("button", { name: "Post it" })
          yield* Effect.promise(() => submit.tap())
          yield* Effect.promise(() => expect(tags).toBeFocused())
          yield* Effect.promise(() => tags.fill("update"))
          yield* Effect.promise(() => page.getByRole("button", { name: "Add", exact: true }).tap())
          yield* Effect.promise(() => expect(tags).toHaveAttribute("aria-required", "false"))
          yield* Effect.promise(() => submit.tap())
          yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        }),
      ))
  })

  test("publishes without prompting to discard submitted changes", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* createVerifiedSession(context)
        const composerResponse = yield* Effect.promise(() => page.goto("/posts/new"))
        const policy =
          composerResponse === null
            ? null
            : yield* Effect.promise(() => composerResponse.headerValue("content-security-policy"))
        expect(policy?.split("; ").find((directive) => directive.startsWith("frame-src "))).toBe(
          "frame-src 'self' https://challenges.cloudflare.com https://www.youtube.com https://open.spotify.com https://w.soundcloud.com https://player.vimeo.com https://geo.dailymotion.com https://platform.x.com https://platform.twitter.com https://embed.tumblr.com",
        )
        yield* fillPost(page, "a finished post", "testing")
        yield* Effect.promise(() =>
          page.getByRole("textbox", { name: "Text", exact: true }).fill(`## Markdown heading

- [x] Ready to share

::embed[Example video]{url="https://www.youtube.com/watch?v=M7lc1UVf-VE"}

:spoiler[The cake is a lie]

:::details[More context]
This starts collapsed.
:::

:::callout[Remember]{kind=tip}
Markdown still works **inside** this callout.
:::

[Example](https://example.com)`),
        )
        yield* Effect.promise(() => page.getByRole("tab", { name: "Preview" }).click())
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "Markdown heading" }).first()).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "Load" }).first()).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "Reveal spoiler" })).toBeVisible(),
        )
        // The Write panel stays mounted to keep undo history, so its textarea also holds this text.
        const preview = page.getByRole("tabpanel", { name: "Preview" })
        yield* Effect.promise(() => expect(preview.getByText("More context")).toBeVisible())
        yield* Effect.promise(() => expect(preview.getByText("Remember")).toBeVisible())

        let publishDialogCount = 0
        const acceptPublishDialog = (dialog: Dialog) => {
          publishDialogCount += 1
          return dialog.accept()
        }
        page.on("dialog", acceptPublishDialog)

        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        yield* Effect.promise(() => expect(page.getByRole("dialog")).toHaveCount(0))
        expect(publishDialogCount).toBe(0)
        page.off("dialog", acceptPublishDialog)

        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "Markdown heading" })).toBeVisible(),
        )
        const externalLink = page.getByRole("link", { name: /Example/u })
        const warningHref = "/external?url=https%3A%2F%2Fexample.com%2F"
        yield* Effect.promise(() => expect(externalLink).toHaveAttribute("href", warningHref))
        yield* Effect.promise(() => expect(externalLink).toHaveAttribute("target", "_blank"))
        yield* Effect.promise(() =>
          expect(externalLink).toHaveAttribute("rel", "ugc nofollow noopener noreferrer"),
        )

        yield* Effect.promise(() => externalLink.click())
        const externalLinkConfirmation = page.getByRole("dialog", {
          name: "Open an external link?",
        })
        yield* Effect.promise(() => expect(externalLinkConfirmation).toBeVisible())
        yield* Effect.promise(() =>
          externalLinkConfirmation.getByRole("button", { name: "Stay here" }).click(),
        )
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))

        const warningPage = yield* Effect.promise(() => context.newPage())
        yield* Effect.promise(() => warningPage.goto(new URL(warningHref, page.url()).toString()))
        yield* Effect.promise(() =>
          expect(warningPage).toHaveURL(/\/external\?url=https%3A%2F%2Fexample\.com%2F$/u),
        )
        yield* Effect.promise(() => expect(warningPage.getByRole("alert")).toBeVisible())
        yield* Effect.promise(() =>
          expect(warningPage.getByLabel("Open external link")).toHaveAttribute(
            "rel",
            "ugc nofollow noopener noreferrer",
          ),
        )
        yield* Effect.promise(() => warningPage.close())

        yield* Effect.promise(() =>
          context.route("https://example.com/**", (route) =>
            route.fulfill({
              contentType: "text/html",
              body: "<!doctype html><title>External</title>",
            }),
          ),
        )
        yield* Effect.promise(() => externalLink.click())
        const destinationPagePromise = page.waitForEvent("popup")
        yield* Effect.promise(() =>
          externalLinkConfirmation.getByRole("button", { name: "Open link" }).click(),
        )
        const destinationPage = yield* Effect.promise(() => destinationPagePromise)
        yield* Effect.promise(() => destinationPage.waitForLoadState("domcontentloaded"))
        yield* Effect.promise(() => expect(destinationPage).toHaveURL("https://example.com/"))
        const openerCleared = yield* Effect.promise(() =>
          destinationPage.evaluate(() => window.opener === null),
        )
        expect(openerCleared).toBe(true)
        yield* Effect.promise(() => destinationPage.close())
        yield* Effect.promise(() => context.unroute("https://example.com/**"))
      }),
    ))

  test("opens the owner editor from post and timeline views", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        test.setTimeout(60_000)
        const { username } = yield* createVerifiedSession(context)
        const postTitle = `editable from anywhere ${username}`
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* fillPost(page, postTitle, "testing")
        yield* Effect.promise(() =>
          page
            .getByRole("textbox", { name: "Text", exact: true })
            .fill("This post should be easy to edit."),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))

        yield* Effect.promise(() => page.locator('article a[href$="/edit"]').first().click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+\/edit$/u))
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "Edit post" })).toBeVisible(),
        )
        yield* Effect.promise(() => expect(page.getByLabel("Title")).toHaveValue(postTitle))

        yield* Effect.promise(() => page.goto("/"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        const timelinePost = page.getByRole("article").filter({
          has: page.getByRole("heading", { name: postTitle }),
        })
        yield* Effect.promise(() => timelinePost.locator('a[href$="/edit"]').first().click())
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "Edit post" })).toBeVisible(),
        )

        yield* Effect.promise(() => page.goto("/posts"))
        yield* Effect.promise(() => expect(page).toHaveURL(new RegExp(`/user/${username}$`, "u")))
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "My posts" })).toHaveCount(0),
        )
      }),
    ))

  test("edits image galleries and retries an upload without changing the saved post", ({
    context,
    page,
  }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        test.setTimeout(90_000)
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* selectFormat(page, "Images")
        yield* fillPost(page, "cats to edit", "cats")
        yield* Effect.promise(() =>
          page.getByLabel("Choose images to upload").setInputFiles([
            { name: "first.png", mimeType: "image/png", buffer: VALID_PNG },
            { name: "second.png", mimeType: "image/png", buffer: VALID_PNG },
          ]),
        )
        yield* Effect.promise(() => expect(page.getByLabel("Alt text")).toHaveCount(2))
        yield* Effect.promise(() => page.getByLabel("Alt text").nth(0).fill("First cat"))
        yield* Effect.promise(() => page.getByLabel("Alt text").nth(1).fill("Second cat"))
        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        const postUrl = page.url()
        yield* Effect.promise(() => page.locator('article a[href$="/edit"]').first().click())
        yield* Effect.promise(() => expect(page.getByLabel("Alt text")).toHaveCount(2))
        yield* Effect.promise(() =>
          expect(page.getByLabel("Alt text").nth(0)).toHaveValue("First cat"),
        )
        expect(
          (yield* Effect.promise(() =>
            new AxeBuilder({ page }).include('[aria-label="Post images"]').analyze(),
          )).violations,
        ).toEqual([])
        const firstAltId = yield* Effect.promise(() =>
          page.getByLabel("Alt text").nth(0).getAttribute("id"),
        )
        const firstImageId = firstAltId?.replace("edit-alt-", "")
        const secondHandle = page.getByRole("button", { name: "Reorder second.png", exact: true })
        yield* Effect.promise(() => secondHandle.focus())
        yield* Effect.promise(() => page.keyboard.press("Space"))
        yield* Effect.promise(() => expect(secondHandle).toHaveAttribute("aria-pressed", "true"))
        yield* Effect.promise(() => page.keyboard.press("ArrowUp"))
        yield* Effect.promise(() =>
          expect(
            page.getByRole("status").filter({ hasText: "was moved over droppable area" }),
          ).toContainText(`droppable area ${firstImageId}`),
        )
        yield* Effect.promise(() => page.keyboard.press("Space"))
        yield* Effect.promise(() =>
          expect(page.getByLabel("Alt text").nth(0)).toHaveValue("Second cat"),
        )
        yield* Effect.promise(() =>
          page.getByRole("button", { name: "Remove first.png", exact: true }).click(),
        )
        yield* Effect.promise(() => page.getByLabel("Alt text").fill("Second cat, updated"))
        yield* Effect.promise(() =>
          page
            .getByLabel("Choose images to add")
            .setInputFiles({ name: "third.png", mimeType: "image/png", buffer: VALID_PNG }),
        )
        yield* Effect.promise(() => expect(page.getByLabel("Alt text")).toHaveCount(2))
        yield* Effect.promise(() => page.getByLabel("Alt text").nth(1).fill("Third cat"))
        yield* Effect.promise(() =>
          page.route("**/media/upload/*", (route) => route.abort("connectionfailed")),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Save changes" }).click())
        yield* Effect.promise(() =>
          expect(page.getByRole("alert").getByText("Change not saved")).toBeVisible(),
        )
        const saved = yield* Effect.promise(() => context.newPage())
        yield* Effect.promise(() => saved.goto(postUrl))
        yield* Effect.promise(() =>
          expect(saved.getByRole("img", { name: "First cat", exact: true })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(saved.getByRole("img", { name: "Second cat", exact: true })).toBeVisible(),
        )
        yield* Effect.promise(() => saved.close())
        yield* Effect.promise(() => page.unroute("**/media/upload/*"))
        yield* Effect.promise(() => page.getByRole("button", { name: "Save changes" }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(postUrl))
        yield* Effect.promise(() =>
          expect(page.getByRole("dialog", { name: "Discard your unsaved changes?" })).toHaveCount(
            0,
          ),
        )
        const gallery = page.getByRole("list", { name: "cats to edit image collection" })
        yield* Effect.promise(() =>
          expect(gallery.getByRole("img").nth(0)).toHaveAttribute("alt", "Second cat, updated"),
        )
        yield* Effect.promise(() =>
          expect(gallery.getByRole("img").nth(1)).toHaveAttribute("alt", "Third cat"),
        )
        yield* Effect.promise(() => page.reload())
        yield* Effect.promise(() => expect(gallery.getByRole("img")).toHaveCount(2))
        yield* Effect.promise(() =>
          expect(gallery.getByRole("img").nth(0)).toHaveAttribute("alt", "Second cat, updated"),
        )
        yield* Effect.promise(() => page.locator('article a[href$="/edit"]').first().click())
        yield* Effect.promise(() =>
          page.getByRole("button", { name: "Remove second.png", exact: true }).click(),
        )
        yield* Effect.promise(() =>
          page.getByRole("button", { name: "Remove third.png", exact: true }).click(),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Save changes" }).click())
        yield* Effect.promise(() =>
          expect(page.getByRole("alert")).toContainText("Keep at least one image before saving."),
        )
        yield* Effect.promise(() =>
          page.getByRole("link", { name: "Timeline", exact: true }).click(),
        )
        const discard = page.getByRole("dialog", { name: "Discard your unsaved changes?" })
        yield* Effect.promise(() => expect(discard).toBeVisible())
        yield* Effect.promise(() =>
          discard.getByRole("button", { name: "Discard changes", exact: true }).click(),
        )
        yield* Effect.promise(() => expect(page).toHaveURL("/"))
      }),
    ))

  test("guards user-provided profile websites", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        const { username } = yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/settings/profile"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        yield* Effect.promise(() => page.getByLabel("Website").fill("https://example.com/profile"))
        yield* Effect.promise(() => page.getByRole("button", { name: "Save profile" }).click())
        yield* Effect.promise(() => expect(page.getByText("Profile updated")).toBeVisible())

        yield* Effect.promise(() => page.goto(`/user/${username}`))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        const website = page.getByRole("link", { name: /Website/u })
        yield* Effect.promise(() =>
          expect(website).toHaveAttribute(
            "href",
            "/external?url=https%3A%2F%2Fexample.com%2Fprofile",
          ),
        )
        yield* Effect.promise(() => expect(website).toHaveAttribute("target", "_blank"))
        yield* Effect.promise(() =>
          expect(website).toHaveAttribute("rel", "ugc nofollow noopener noreferrer me"),
        )

        yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
        yield* Effect.promise(() => website.click())
        yield* Effect.promise(() =>
          expect(page.getByRole("dialog", { name: "Open an external link?" })).toBeVisible(),
        )
      }),
    ))

  test("confirms before discarding unfinished composer changes", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* fillPost(page, "an unfinished post", "draft")

        yield* Effect.promise(() => page.getByRole("link", { name: "Timeline" }).click())
        const confirmation = page.getByRole("dialog")
        yield* Effect.promise(() => expect(confirmation).toBeVisible())

        yield* Effect.promise(() =>
          confirmation.getByRole("button", { name: "Keep editing" }).click(),
        )
        yield* Effect.promise(() => expect(page).toHaveURL(/\/posts\/new$/u))
        yield* Effect.promise(() =>
          expect(page.getByLabel("Title")).toHaveValue("an unfinished post"),
        )

        yield* Effect.promise(() => page.getByRole("link", { name: "Timeline" }).click())
        yield* Effect.promise(() =>
          confirmation.getByRole("button", { name: "Discard changes" }).click(),
        )
        yield* Effect.promise(() => expect(page).toHaveURL(/\/$/u))
      }),
    ))

  test("keeps animated social actions functional with reduced motion", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        test.setTimeout(60_000)
        const { username } = yield* createVerifiedSession(context)
        const postTitle = `motion without the fuss ${username}`
        yield* Effect.promise(() => page.emulateMedia({ reducedMotion: "reduce" }))
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* fillPost(page, postTitle, "testing")
        yield* Effect.promise(() =>
          page
            .getByRole("textbox", { name: "Text", exact: true })
            .fill("A small post for checking reactions and comments."),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))

        const postActions = page.getByRole("navigation", { name: "Post actions" })
        const heart = postActions.getByRole("button", { name: "Heart", exact: true })
        yield* Effect.promise(() => heart.click())
        yield* Effect.promise(() => expect(heart).toHaveAttribute("aria-pressed", "true"))
        yield* Effect.promise(() => expect(heart).toContainText("1"))

        yield* Effect.promise(() => context.grantPermissions(["clipboard-read", "clipboard-write"]))
        yield* Effect.promise(() => page.goto("/"))
        yield* Effect.promise(() => page.locator('[data-hydrated="true"]').waitFor())
        const timelinePost = page.getByRole("article").filter({
          has: page.getByRole("heading", { name: postTitle }),
        })
        const timelineActions = timelinePost.getByRole("group", {
          name: `Actions for ${postTitle}`,
        })
        const timelineHeart = timelineActions.getByRole("button", { name: "Heart", exact: true })
        yield* Effect.promise(() => expect(timelineHeart).toHaveAttribute("aria-pressed", "true"))
        yield* Effect.promise(() => timelineHeart.click())
        yield* Effect.promise(() => expect(timelineHeart).toHaveAttribute("aria-pressed", "false"))

        const copyLinkButton = timelineActions.getByRole("button", { name: "Copy link" })
        yield* Effect.promise(() => copyLinkButton.click())
        yield* Effect.promise(() => expect(copyLinkButton).toHaveAttribute("data-copied", "true"))
        yield* Effect.promise(() =>
          expect(timelineActions.getByRole("status")).toHaveText("Link copied."),
        )
        yield* Effect.promise(() =>
          expect
            .poll(() => page.evaluate(() => navigator.clipboard.readText()))
            .toMatch(/\/post\/[a-z0-9]+$/u),
        )

        yield* Effect.promise(() =>
          timelineActions.getByRole("link", { name: /Comments/u }).click(),
        )
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+#discussion$/u))

        const commentImageRequests: string[] = []
        page.on("request", (request) => {
          if (request.url().startsWith("https://images.example/")) {
            commentImageRequests.push(request.url())
          }
        })
        const commentText = `The **animated discussion** still works.

![A curious cat](https://images.example/cat.png)

https://youtu.be/dQw4w9WgXcQ`
        const commentInput = page.getByLabel("Add a comment")
        yield* Effect.promise(() => expect(commentInput).toBeVisible({ timeout: 15_000 }))
        yield* Effect.promise(() => commentInput.fill(commentText))
        yield* Effect.promise(() => page.getByRole("button", { name: "Post comment" }).click())
        const comment = page.getByRole("article").filter({
          has: page.getByText("animated discussion", { exact: true }),
        })
        yield* Effect.promise(() => expect(comment).toBeVisible())
        yield* Effect.promise(() =>
          expect(comment.getByText("animated discussion")).toHaveCSS("font-weight", "600"),
        )
        yield* Effect.promise(() =>
          expect(comment.getByRole("link", { name: /Image: A curious cat/u })).toBeVisible(),
        )
        yield* Effect.promise(() => expect(comment.getByText("YouTube embed")).toHaveCount(0))
        yield* Effect.promise(() => expect(comment.locator("iframe")).toHaveCount(0))
        expect(commentImageRequests).toEqual([])
        yield* Effect.promise(() => expect(comment.getByText("Sending…")).toHaveCount(0))

        yield* Effect.promise(() => comment.getByRole("button", { name: "Delete comment" }).click())
        const confirmation = page.getByRole("dialog", { name: "Delete this comment?" })
        yield* Effect.promise(() =>
          confirmation.getByRole("button", { name: "Delete comment" }).click(),
        )
        yield* Effect.promise(() => expect(comment).toHaveCount(0))
        yield* Effect.promise(() => expect(page.getByText("No comments yet")).toBeVisible())
      }),
    ))

  test("accepts dropped images and normalizes incorrect browser metadata", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* selectFormat(page, "Images")
        yield* fillPost(page, "the extension is lying", "testing")

        const dropzone = page.getByRole("region", { name: "Image dropzone" })
        yield* Effect.promise(() => expect(dropzone).toBeVisible())
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "Browse images" })).toBeVisible(),
        )
        const dataTransfer = yield* Effect.promise(() =>
          page.evaluateHandle(
            ({ bytes }) => {
              const transfer = new DataTransfer()
              transfer.items.add(
                new File([Uint8Array.from(bytes)], "actually-a-png.jpg", { type: "image/jpeg" }),
              )
              return transfer
            },
            { bytes: Array.from(VALID_PNG) },
          ),
        )
        yield* Effect.promise(() => dropzone.dispatchEvent("drop", { dataTransfer }))
        yield* Effect.promise(() => dataTransfer.dispose())

        yield* Effect.promise(() =>
          expect(
            page.getByRole("button", { name: "View actually-a-png.png full size" }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          page.getByLabel("Alt text").fill("A tiny valid PNG with misleading metadata"),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())

        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "the extension is lying" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(
            page.getByRole("img", { name: "A tiny valid PNG with misleading metadata" }),
          ).toBeVisible(),
        )
      }),
    ))

  test("converts a rotated JPEG above the sanitizer pixel limit to an upright WebP", ({
    context,
    page,
  }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        yield* createVerifiedSession(context)
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* selectFormat(page, "Images")
        yield* fillPost(page, "a big sideways photo", "photos")

        // A 2400 x 1000 JPEG (2.4 megapixels) whose EXIF orientation 6 makes it upright at 1000 x 2400.
        const blob = yield* Effect.promise(() =>
          page.evaluateHandle(() => {
            const canvas = new OffscreenCanvas(2400, 1000)
            const drawing = canvas.getContext("2d")
            if (!drawing) return null
            drawing.fillStyle = "#e8735a"
            drawing.fillRect(0, 0, 2400, 1000)
            return canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 })
          }),
        )
        const bytes = yield* Effect.promise(() =>
          blob.evaluateHandle((jpegBlob) => jpegBlob?.arrayBuffer() ?? null),
        )
        const jpeg = yield* Effect.promise(() =>
          bytes.evaluate((buffer) => {
            if (!buffer) return null
            const encoded = new Uint8Array(buffer)
            const tiff = [
              0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0,
            ]
            const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, 0, 0, 0, 0]
            const exif = [0xff, 0xe1, 0, payload.length + 2, ...payload]
            return [...encoded.slice(0, 2), ...exif, ...encoded.slice(2)]
          }),
        )

        assert.ok(jpeg, "Canvas rendering is unavailable.")
        const uploadResponse = page.waitForResponse(
          (response) =>
            response.url().includes("/media/upload/") && response.request().method() === "PUT",
        )
        yield* Effect.promise(() =>
          page.getByLabel("Choose images to upload").setInputFiles({
            name: "sideways.jpg",
            mimeType: "image/jpeg",
            buffer: Buffer.from(jpeg),
          }),
        )
        yield* Effect.promise(() =>
          page.getByLabel("Alt text").fill("A coral photo standing upright"),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())

        const upload = yield* Effect.promise(() => uploadResponse)
        expect(upload.request().headers()["content-type"]).toBe("image/webp")
        expect(upload.status()).toBe(200)
        const uploadBody: unknown = yield* readTestBody(() => upload.json())
        expect(uploadBody).toMatchObject({
          status: "ready",
          width: 1000,
          height: 2400,
        })
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        yield* Effect.promise(() =>
          expect(page.getByRole("img", { name: "A coral photo standing upright" })).toBeVisible(),
        )
      }),
    ))

  test("posts text and images and recovers failed image and video uploads", ({ context, page }) =>
    runNodeTestPromise(
      Effect.gen(function* () {
        test.setTimeout(180_000)
        const pageErrors: string[] = []
        const consoleErrors: string[] = []
        const requestFailures: string[] = []
        const errorResponses: string[] = []
        page.on("pageerror", (error) => pageErrors.push(error.message))
        page.on("console", (message) => {
          if (message.type() === "error") consoleErrors.push(message.text())
        })
        page.on("requestfailed", (request) =>
          requestFailures.push(`${request.url()}: ${request.failure()?.errorText ?? "unknown"}`),
        )
        page.on("response", (response) => {
          if (response.status() < 400) return
          void runNodeTestPromise(
            readTestBody(() => response.text()).pipe(
              Effect.map((text) =>
                errorResponses.push(
                  `${response.status().toString()} ${response.url()}: ${text.slice(0, 500)}`,
                ),
              ),
            ),
          )
        })
        yield* createVerifiedSession(context)

        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "Make a post" })).toBeVisible(),
        )
        yield* fillPost(page, "look at this little guy", "art")
        yield* Effect.promise(() =>
          page
            .getByRole("textbox", { name: "Text", exact: true })
            .fill("found this earlier and had to put it somewhere"),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "look at this little guy" })).toBeVisible(),
        )
        expect(pageErrors).toEqual([])
        expect(consoleErrors).toEqual([])
        expect(requestFailures).toEqual([])
        expect(errorResponses).toEqual([])

        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* selectFormat(page, "Images")
        yield* fillPost(page, "two extremely important cats", "cats")
        yield* Effect.promise(() =>
          page.getByLabel("Choose images to upload").setInputFiles([
            { name: "cat-a.png", mimeType: "image/png", buffer: VALID_PNG },
            { name: "cat-b.png", mimeType: "image/png", buffer: VALID_PNG },
          ]),
        )
        const altTextInputs = page.getByLabel("Alt text")
        yield* Effect.promise(() =>
          altTextInputs.nth(0).fill("A small orange cat sitting on a blanket"),
        )
        yield* Effect.promise(() =>
          altTextInputs.nth(1).fill("A gray cat looking directly at the camera"),
        )
        const firstComposerImage = page.getByRole("button", {
          name: "View cat-a.png full size",
        })
        yield* Effect.promise(() => firstComposerImage.click())
        const composerImageViewer = page.getByRole("dialog", {
          name: "Selected image viewer",
        })
        yield* Effect.promise(() =>
          expect(
            composerImageViewer
              .getByRole("group", { name: "1 of 2" })
              .getByRole("img", { name: "A small orange cat sitting on a blanket" }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(composerImageViewer.getByRole("button", { name: "Zoom in" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          composerImageViewer.getByRole("button", { name: "Next" }).click(),
        )
        yield* Effect.promise(() =>
          expect(
            composerImageViewer
              .getByRole("group", { name: "2 of 2" })
              .getByRole("img", { name: "A gray cat looking directly at the camera" }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          composerImageViewer.getByRole("button", { name: "Close" }).click(),
        )
        yield* Effect.promise(() => expect(composerImageViewer).toBeHidden())
        yield* Effect.promise(() => expect(firstComposerImage).toBeFocused())
        const imagePostButton = page.getByRole("button", { name: "Post it" })
        yield* Effect.promise(() => expect(imagePostButton).toBeEnabled({ timeout: 30_000 }))
        yield* Effect.promise(() => imagePostButton.click())
        yield* Effect.promise(() => expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u))
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "two extremely important cats" })).toBeVisible(),
        )
        const postUrl = page.url()
        const imageCollection = page.getByRole("list", {
          name: "two extremely important cats image collection",
        })
        yield* Effect.promise(() => expect(imageCollection.getByRole("img")).toHaveCount(2))
        // The masonry gallery is a grid with three columns at desktop width.
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              imageCollection.evaluate(
                (element) => getComputedStyle(element).gridTemplateColumns.split(" ").length,
              ),
            )
            .toBe(3),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Choose an image" })).toHaveCount(0),
        )
        yield* Effect.promise(() =>
          expect(page.getByText("2 images", { exact: true })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("link", { name: "0 comments" })).toBeVisible(),
        )

        const secondImageTrigger = imageCollection.getByRole("button", {
          name: "Expand image 2 of 2",
        })
        yield* Effect.promise(() => secondImageTrigger.click())
        const imageViewer = page.getByRole("dialog", {
          name: "two extremely important cats image viewer",
        })
        yield* Effect.promise(() => expect(imageViewer).toBeVisible())
        yield* Effect.promise(() =>
          expect(
            imageViewer
              .getByRole("group", { name: "2 of 2" })
              .getByRole("img", { name: "A gray cat looking directly at the camera" }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() => imageViewer.getByRole("button", { name: "Previous" }).click())
        yield* Effect.promise(() =>
          expect(
            imageViewer
              .getByRole("group", { name: "1 of 2" })
              .getByRole("img", { name: "A small orange cat sitting on a blanket" }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() => imageViewer.getByRole("button", { name: "Close" }).click())
        yield* Effect.promise(() => expect(imageViewer).toBeHidden())
        yield* Effect.promise(() => expect(secondImageTrigger).toBeFocused())

        const galleryLayout = page.getByRole("group", { name: "Gallery layout" })
        yield* Effect.promise(() =>
          expect(galleryLayout.getByRole("button", { name: "Masonry layout" })).toHaveAttribute(
            "aria-pressed",
            "true",
          ),
        )
        yield* Effect.promise(() =>
          galleryLayout.getByRole("button", { name: "Image browser layout" }).click(),
        )
        yield* Effect.promise(() =>
          expect.poll(() => new URL(page.url()).searchParams.get("layout")).toBe("browser"),
        )
        yield* Effect.promise(() =>
          expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("0"),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Choose an image" })).toBeVisible(),
        )
        yield* Effect.promise(() => expect(page.getByText("Image 1 of 2")).toBeVisible())
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "Previous" })).toBeDisabled(),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Next" }).click())
        yield* Effect.promise(() =>
          expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("1"),
        )
        yield* Effect.promise(() => expect(page.getByText("Image 2 of 2")).toBeVisible())
        yield* Effect.promise(() =>
          expect(page.getByRole("button", { name: "Next" })).toBeDisabled(),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Previous" }).click())
        yield* Effect.promise(() =>
          expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("0"),
        )

        yield* Effect.promise(() => page.getByRole("link", { name: "Show image 2 of 2" }).click())
        yield* Effect.promise(() =>
          expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("1"),
        )
        yield* Effect.promise(() =>
          expect(
            page.getByRole("img", { name: "A gray cat looking directly at the camera" }),
          ).toBeVisible(),
        )

        yield* Effect.promise(() =>
          galleryLayout.getByRole("button", { name: "Masonry layout" }).click(),
        )
        yield* Effect.promise(() =>
          expect.poll(() => new URL(page.url()).searchParams.get("layout")).toBe("masonry"),
        )
        yield* Effect.promise(() => expect(imageCollection).toBeVisible())
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Choose an image" })).toHaveCount(0),
        )

        yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              imageCollection.evaluate(
                (element) => getComputedStyle(element).gridTemplateColumns.split(" ").length,
              ),
            )
            .toBe(2),
        )
        yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 720 }))

        yield* Effect.promise(() => page.goto(`${postUrl}?image=1`))
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Choose an image" })).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(
            page.getByRole("img", { name: "A gray cat looking directly at the camera" }),
          ).toBeVisible(),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("list", { name: /image collection/u })).toHaveCount(0),
        )

        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* selectFormat(page, "Images")
        yield* fillPost(page, "the whole camera roll", "gallery")
        yield* Effect.promise(() =>
          page.getByLabel("Choose images to upload").setInputFiles(
            generateN(20).map((number) => ({
              name: `gallery-${number.toString().padStart(2, "0")}.png`,
              mimeType: "image/png",
              buffer: VALID_PNG,
            })),
          ),
        )
        yield* Effect.promise(() =>
          expect(
            page.getByRole("button", { name: /View gallery-\d+\.png full size/u }),
          ).toHaveCount(20),
        )
        const longGalleryPostButton = page.getByRole("button", { name: "Post it" })
        yield* Effect.promise(() => expect(longGalleryPostButton).toBeEnabled({ timeout: 30_000 }))
        yield* Effect.promise(() => longGalleryPostButton.click())
        yield* Effect.promise(() =>
          expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u, { timeout: 30_000 }),
        )
        yield* Effect.promise(() =>
          expect(page.getByRole("heading", { name: "the whole camera roll" })).toBeVisible(),
        )
        const longGallery = page.getByRole("list", { name: /image collection/u })
        yield* Effect.promise(() => expect(longGallery.locator("img")).toHaveCount(20))
        yield* Effect.promise(() => page.mouse.move(0, 0))
        yield* Effect.promise(() => expect(page.locator("[data-sonner-toast]")).toHaveCount(0))
        yield* Effect.promise(() => longGallery.getByRole("button").nth(9).scrollIntoViewIfNeeded())
        const quickActions = page.getByRole("navigation", { name: "Quick post actions" })
        yield* Effect.promise(() => expect(quickActions).toBeVisible())
        yield* Effect.promise(() => quickActions.getByRole("link", { name: "Comments 0" }).click())
        yield* Effect.promise(() => expect(page).toHaveURL(/#discussion$/u))
        yield* Effect.promise(() => expect(quickActions).toHaveCount(0))
        yield* Effect.promise(() =>
          expect(page.getByRole("navigation", { name: "Post actions" })).toBeVisible(),
        )

        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* selectFormat(page, "Images")
        yield* fillPost(page, "this upload should recover", "testing")
        yield* Effect.promise(() =>
          page.getByLabel("Choose images to upload").setInputFiles({
            name: "broken.png",
            mimeType: "image/png",
            buffer: Buffer.from("this is not a PNG"),
          }),
        )
        yield* Effect.promise(() =>
          expect(page.getByText("Couldn’t prepare broken.png")).toBeVisible(),
        )
        yield* Effect.promise(() => expect(page.getByLabel("Alt text")).toHaveCount(0))
        yield* Effect.promise(() => expect(page).toHaveURL(/\/posts\/new$/u))

        yield* Effect.promise(() =>
          page.route("https://upload.videodelivery.net/**", (route) =>
            route.abort("connectionfailed"),
          ),
        )
        yield* Effect.promise(() => page.goto("/posts/new"))
        yield* selectFormat(page, "Video")
        yield* fillPost(page, "weekend video", "video")
        yield* Effect.promise(() =>
          page.getByLabel("Choose a video to upload").setInputFiles({
            name: "weekend.mp4",
            mimeType: "video/mp4",
            buffer: Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex"),
          }),
        )
        yield* Effect.promise(() => page.getByRole("button", { name: "Post it" }).click())
        yield* Effect.promise(() =>
          expect(page.getByRole("alert").getByText("Couldn’t post this")).toBeVisible({
            timeout: 30_000,
          }),
        )
        yield* Effect.promise(() => expect(page).toHaveURL(/\/posts\/new$/u))
      }),
    ))
})
