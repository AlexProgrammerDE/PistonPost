import { readdir, readFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { AxeBuilder } from "@axe-core/playwright"
import { expect, test, type BrowserContext, type Dialog, type Page } from "@playwright/test"

import { generateN } from "../../src/lib/generate-n"

const CAPTCHA_TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX"
const TEST_PASSWORD = "PistonPost-Test-2026!"
let testSessionSequence = 0
const testClientAddressOffset = Date.now() % 254
const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
)

async function verificationCodeSince(startedAt: number) {
  const temporaryEntries = await readdir(tmpdir(), { withFileTypes: true })
  const messages = (
    await Promise.all(
      temporaryEntries
        .filter((entry) => entry.isDirectory() && entry.name.startsWith("miniflare-"))
        .map(async (entry) => {
          const emailDirectory = join(tmpdir(), entry.name, "email", "email-text")
          let emailFiles
          try {
            emailFiles = await readdir(emailDirectory, { withFileTypes: true })
          } catch {
            return []
          }
          return Promise.all(
            emailFiles
              .filter((emailFile) => emailFile.isFile() && emailFile.name.endsWith(".txt"))
              .map(async (emailFile) => {
                const path = join(emailDirectory, emailFile.name)
                const metadata = await stat(path)
                return metadata.mtimeMs < startedAt
                  ? null
                  : { modifiedAt: metadata.mtimeMs, content: await readFile(path, "utf8") }
              }),
          )
        }),
    )
  ).flatMap((group) => group.filter((message) => message !== null))

  for (const message of messages.toSorted((left, right) => right.modifiedAt - left.modifiedAt)) {
    const match = /\b\d{6}\b/u.exec(message.content)
    if (match) return match[0]
  }
  return null
}

async function createVerifiedSession(context: BrowserContext) {
  const stamp = Date.now().toString()
  const email = `author-${stamp}@example.com`
  const username = `moss_${stamp}`
  const clientAddressOctet = ((testClientAddressOffset + testSessionSequence++) % 254) + 1
  const clientAddress = `192.0.2.${String(clientAddressOctet)}`
  const authHeaders = {
    Origin: "http://localhost:3000",
    "cf-connecting-ip": clientAddress,
    "x-captcha-response": CAPTCHA_TEST_TOKEN,
  }
  const startedAt = Date.now() - 1000
  const signUp = await context.request.post("/api/auth/sign-up/email", {
    headers: authHeaders,
    data: {
      email,
      password: TEST_PASSWORD,
      name: "Moss",
      username,
    },
  })
  expect(signUp.status()).toBe(200)

  // The poll callback writes here. A property keeps TypeScript from narrowing it to null.
  const latest: { code: string | null } = { code: null }
  await expect
    .poll(async () => {
      latest.code = await verificationCodeSince(startedAt)
      return latest.code
    })
    .not.toBeNull()
  const verificationCode = latest.code
  if (!verificationCode) throw new Error("The local verification email was not written.")

  const verification = await context.request.post("/api/auth/email-otp/verify-email", {
    headers: {
      Origin: "http://localhost:3000",
      "cf-connecting-ip": clientAddress,
    },
    data: { email, otp: verificationCode },
  })
  expect(verification.status()).toBeLessThan(400)

  const session = await context.request.get("/api/auth/get-session", {
    headers: { "cf-connecting-ip": clientAddress },
  })
  expect(session.status()).toBe(200)
  expect(await session.json()).toMatchObject({ user: { email, emailVerified: true } })
  await context.route("http://localhost:3000/**", async (route) => {
    await route.continue({
      headers: { ...route.request().headers(), "cf-connecting-ip": clientAddress },
    })
  })
  return { username }
}

async function selectFormat(page: Page, format: "Text" | "Images" | "Video") {
  await page.locator('[data-hydrated="true"]').waitFor()
  await page.getByRole("radio", { name: format, exact: true }).check()
}

async function fillPost(page: Page, title: string, tag: string) {
  await page.locator('[data-hydrated="true"]').waitFor()
  await page.getByLabel("Title").fill(title)
  const tags = page.getByLabel("Tags")
  await tags.fill(tag)
  await tags.press("Enter")
}

function waitForUserUpdate(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/auth/update-user") && response.request().method() === "POST",
  )
}

test.describe.serial("authenticated authoring", () => {
  // The consent banner sits over the bottom corner, where it covers buttons such as "Post it".
  test.beforeEach(async ({ page }) => {
    const banner = page.getByRole("region", { name: "Analytics cookies" })
    await page.addLocatorHandler(banner, async () => {
      await banner.getByRole("button", { name: "Decline", exact: true }).click()
    })
  })

  test("recovers a local text draft and clears it when the account signs out", async ({
    context,
    page,
  }, testInfo) => {
    test.setTimeout(60_000)
    await createVerifiedSession(context)
    await page.goto("/posts/new")
    await page.locator('[data-hydrated="true"]').waitFor()
    await fillPost(page, "Something worth sharing", "notes")
    const textContent =
      "A few pictures, a passing thought, or something that made you laugh. Put it here."
    await page.getByRole("textbox", { name: "Text", exact: true }).fill(textContent)
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("pistonpost.composer-draft.v1")))
      .toContain(textContent)
    page.on("dialog", (dialog) => void dialog.accept())
    await page.reload()
    await page.locator('[data-hydrated="true"]').waitFor()
    await page.getByRole("button", { name: "Restore draft", exact: true }).click()
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Something worth sharing")
    await expect(page.getByRole("textbox", { name: "Text", exact: true })).toHaveValue(textContent)
    await page.setViewportSize({ width: 1366, height: 900 })
    await expect(page.getByRole("status", { name: "Loading account menu" })).toBeHidden()
    await page.screenshot({
      path: testInfo.outputPath("composer-desktop.png"),
      animations: "disabled",
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({
      path: testInfo.outputPath("composer-mobile.png"),
      animations: "disabled",
    })
    const signOut = await context.request.post("/api/auth/sign-out", {
      data: {},
      headers: { Origin: "http://localhost:3000" },
    })
    expect(signOut.ok()).toBe(true)
    await page.reload()
    await expect(
      page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }),
    ).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("pistonpost.composer-draft.v1")))
      .toBeNull()
  })

  test("imports a shared image only after confirmation and keeps it off the server", async ({
    context,
    page,
  }) => {
    await createVerifiedSession(context)
    await page.goto("/posts/new")
    await page.locator('[data-hydrated="true"]').waitFor()
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true)
    const writes: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (
        request.method() !== "GET" &&
        (url.pathname.startsWith("/_serverFn/") || url.pathname.startsWith("/media/"))
      )
        writes.push(url.pathname)
    })
    await page.evaluate(
      (bytes) => {
        const form = document.createElement("form")
        form.action = "/share"
        form.method = "POST"
        form.enctype = "multipart/form-data"
        const input = document.createElement("input")
        input.type = "file"
        input.name = "files"
        const transfer = new DataTransfer()
        transfer.items.add(new File([new Uint8Array(bytes)], "shared.png", { type: "image/png" }))
        input.files = transfer.files
        form.appendChild(input)
        document.body.appendChild(form)
        form.submit()
      },
      [...VALID_PNG],
    )
    await expect(page).toHaveURL(/shareId=/u)
    await page.locator('[data-hydrated="true"]').waitFor()
    await expect(page.getByRole("button", { name: "View shared.png full size" })).toHaveCount(0)
    await page.getByRole("button", { name: "Add to post", exact: true }).click()
    await expect(page.getByRole("button", { name: "View shared.png full size" })).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByRole("button", { name: "Add to post", exact: true })).toHaveCount(0)
    expect(writes).toEqual([])
    page.on("dialog", (dialog) => void dialog.accept())
    await page.reload()
    await expect(page.getByText("This share is no longer available")).toBeVisible()
    await expect(page.getByRole("button", { name: "View shared.png full size" })).toHaveCount(0)
  })

  test("autosaves optional notification switches while required categories stay on", async ({
    context,
    page,
  }) => {
    await createVerifiedSession(context)
    await page.goto("/settings/notifications")
    await page.locator('[data-hydrated="true"]').waitFor()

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

    await expect(comments).toBeChecked()
    await expect(replies).toBeChecked()
    await expect(productUpdates).not.toBeChecked()
    await expect(pushComments).toBeChecked()
    await expect(securityEmail).toBeChecked()
    await expect(securityEmail).toBeDisabled()
    await expect(securityPush).toBeChecked()
    await expect(securityPush).toBeDisabled()
    await expect(moderationEmail).toBeChecked()
    await expect(moderationEmail).toBeDisabled()
    await expect(moderationPush).toBeChecked()
    await expect(moderationPush).toBeDisabled()
    await expect(page.getByRole("button", { name: "Save preferences" })).toHaveCount(0)

    await comments.click()
    await expect(comments.locator("xpath=..").getByRole("status")).toHaveText("Saved")
    await productUpdates.click()
    await expect(productUpdates.locator("xpath=..").getByRole("status")).toHaveText("Saved")
    await pushComments.click()
    await expect(pushComments.locator("xpath=..").getByRole("status")).toHaveText("Saved")

    await page.reload()
    await page.locator('[data-hydrated="true"]').waitFor()
    await expect(page.getByRole("switch", { name: "Comments by email" })).not.toBeChecked()
    await expect(page.getByRole("switch", { name: "Replies by email" })).toBeChecked()
    await expect(page.getByRole("switch", { name: "Product updates by email" })).toBeChecked()
    await expect(
      page.getByRole("switch", { name: "Comments by push notification" }),
    ).not.toBeChecked()
  })

  test("uploads, serves, and deletes a managed avatar", async ({ context, page }) => {
    const { username } = await createVerifiedSession(context)
    await page.goto("/settings/profile")
    await page.locator('[data-hydrated="true"]').waitFor()

    const fileChooserPromise = page.waitForEvent("filechooser")
    await page.getByRole("button", { name: "Change avatar" }).click()
    await page.getByRole("menuitem", { name: "Upload avatar" }).click()
    const fileChooser = await fileChooserPromise
    const avatarUpdatePromise = waitForUserUpdate(page)
    await fileChooser.setFiles({
      name: "moss-avatar.png",
      mimeType: "image/png",
      buffer: VALID_PNG,
    })
    expect((await avatarUpdatePromise).status()).toBe(200)
    await page.reload()
    await page.locator('[data-hydrated="true"]').waitFor()

    const avatar = page.getByRole("img", { name: username }).first()
    await expect(avatar).toHaveAttribute("src", /\/media\/image\/[^/]+\/avatar\?v=\d+/u)
    const avatarSource = await avatar.getAttribute("src")
    expect(avatarSource).not.toBeNull()
    if (!avatarSource) throw new Error("The managed avatar URL was not rendered.")

    const avatarUrl = new URL(avatarSource, page.url())
    avatarUrl.searchParams.set("width", "96")
    const avatarResponse = await context.request.get(avatarUrl.toString())
    expect(avatarResponse.status()).toBe(200)
    expect(avatarResponse.headers()["content-type"]).toContain("image/webp")

    await page.route("**/media/image/**", (route) => route.abort())
    await page.goto(`/user/${username}`)
    await page.locator('[data-hydrated="true"]').waitFor()
    const profileAvatar = page.locator('header [data-slot="avatar"]')
    const profileImage = profileAvatar.locator('[data-slot="avatar-image"]')
    const fallback = profileAvatar.locator('[data-slot="avatar-fallback"]')
    await expect(profileImage).toHaveAttribute("data-error", "")
    // "Moss" is one word, so its initials are one letter.
    await expect(fallback).toHaveText("M")
    const avatarBox = await profileAvatar.boundingBox()
    const fallbackBox = await fallback.boundingBox()
    expect(fallbackBox).toEqual(avatarBox)
    await page.unroute("**/media/image/**")

    await page.goto("/settings/profile")
    await page.locator('[data-hydrated="true"]').waitFor()
    await page.getByRole("button", { name: "Change avatar" }).click()
    const avatarDeletePromise = waitForUserUpdate(page)
    await page.getByRole("menuitem", { name: "Delete avatar" }).click()
    expect((await avatarDeletePromise).status()).toBe(200)
    await expect
      .poll(async () => (await context.request.get(avatarSource)).status(), {
        timeout: 15_000,
      })
      .toBe(404)
  })

  test("publishes without prompting to discard submitted changes", async ({ context, page }) => {
    await createVerifiedSession(context)
    const composerResponse = await page.goto("/posts/new")
    const policy = await composerResponse?.headerValue("content-security-policy")
    expect(policy?.split("; ").find((directive) => directive.startsWith("frame-src "))).toBe(
      "frame-src 'self' https://challenges.cloudflare.com https://www.youtube.com https://open.spotify.com https://w.soundcloud.com https://player.vimeo.com https://geo.dailymotion.com https://platform.x.com https://platform.twitter.com https://embed.tumblr.com",
    )
    await fillPost(page, "a finished post", "testing")
    await page.getByRole("textbox", { name: "Text", exact: true }).fill(`## Markdown heading

- [x] Ready to share

::embed[Example video]{url="https://www.youtube.com/watch?v=M7lc1UVf-VE"}

:spoiler[The cake is a lie]

:::details[More context]
This starts collapsed.
:::

:::callout[Remember]{kind=tip}
Markdown still works **inside** this callout.
:::

[Example](https://example.com)`)
    await page.getByRole("tab", { name: "Preview" }).click()
    await expect(page.getByRole("heading", { name: "Markdown heading" }).first()).toBeVisible()
    await expect(page.getByRole("button", { name: "Load" }).first()).toBeVisible()
    await expect(page.getByRole("button", { name: "Reveal spoiler" })).toBeVisible()
    // The Write panel stays mounted to keep undo history, so its textarea also holds this text.
    const preview = page.getByRole("tabpanel", { name: "Preview" })
    await expect(preview.getByText("More context")).toBeVisible()
    await expect(preview.getByText("Remember")).toBeVisible()

    let publishDialogCount = 0
    const acceptPublishDialog = async (dialog: Dialog) => {
      publishDialogCount += 1
      await dialog.accept()
    }
    page.on("dialog", acceptPublishDialog)

    await page.getByRole("button", { name: "Post it" }).click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(publishDialogCount).toBe(0)
    page.off("dialog", acceptPublishDialog)

    await expect(page.getByRole("heading", { name: "Markdown heading" })).toBeVisible()
    const externalLink = page.getByRole("link", { name: /Example/u })
    const warningHref = "/external?url=https%3A%2F%2Fexample.com%2F"
    await expect(externalLink).toHaveAttribute("href", warningHref)
    await expect(externalLink).toHaveAttribute("target", "_blank")
    await expect(externalLink).toHaveAttribute("rel", "ugc nofollow noopener noreferrer")

    await externalLink.click()
    const externalLinkConfirmation = page.getByRole("dialog", {
      name: "Open an external link?",
    })
    await expect(externalLinkConfirmation).toBeVisible()
    await externalLinkConfirmation.getByRole("button", { name: "Stay here" }).click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)

    const warningPage = await context.newPage()
    await warningPage.goto(new URL(warningHref, page.url()).toString())
    await expect(warningPage).toHaveURL(/\/external\?url=https%3A%2F%2Fexample\.com%2F$/u)
    await expect(warningPage.getByRole("alert")).toBeVisible()
    await expect(warningPage.getByLabel("Open external link")).toHaveAttribute(
      "rel",
      "ugc nofollow noopener noreferrer",
    )
    await warningPage.close()

    await context.route("https://example.com/**", async (route) => {
      await route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>External</title>",
      })
    })
    await externalLink.click()
    const destinationPagePromise = page.waitForEvent("popup")
    await externalLinkConfirmation.getByRole("button", { name: "Open link" }).click()
    const destinationPage = await destinationPagePromise
    await destinationPage.waitForLoadState("domcontentloaded")
    await expect(destinationPage).toHaveURL("https://example.com/")
    expect(await destinationPage.evaluate(() => window.opener === null)).toBe(true)
    await destinationPage.close()
    await context.unroute("https://example.com/**")
  })

  test("opens the owner editor from post and timeline views", async ({ context, page }) => {
    test.setTimeout(60_000)
    const { username } = await createVerifiedSession(context)
    const postTitle = `editable from anywhere ${username}`
    await page.goto("/posts/new")
    await fillPost(page, postTitle, "testing")
    await page
      .getByRole("textbox", { name: "Text", exact: true })
      .fill("This post should be easy to edit.")
    await page.getByRole("button", { name: "Post it" }).click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)

    await page.locator('article a[href$="/edit"]').first().click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+\/edit$/u)
    await expect(page.getByRole("heading", { name: "Edit post" })).toBeVisible()
    await expect(page.getByLabel("Title")).toHaveValue(postTitle)

    await page.goto("/")
    await page.locator('[data-hydrated="true"]').waitFor()
    const timelinePost = page.getByRole("article").filter({
      has: page.getByRole("heading", { name: postTitle }),
    })
    await timelinePost.locator('a[href$="/edit"]').first().click()
    await expect(page.getByRole("heading", { name: "Edit post" })).toBeVisible()

    await page.goto("/posts")
    await expect(page).toHaveURL(new RegExp(`/user/${username}$`, "u"))
    await expect(page.getByRole("heading", { name: "My posts" })).toHaveCount(0)
  })

  test("edits image galleries and retries an upload without changing the saved post", async ({
    context,
    page,
  }) => {
    test.setTimeout(90_000)
    await createVerifiedSession(context)
    await page.goto("/posts/new")
    await selectFormat(page, "Images")
    await fillPost(page, "cats to edit", "cats")
    await page.getByLabel("Choose images to upload").setInputFiles([
      { name: "first.png", mimeType: "image/png", buffer: VALID_PNG },
      { name: "second.png", mimeType: "image/png", buffer: VALID_PNG },
    ])
    await expect(page.getByLabel("Alt text")).toHaveCount(2)
    await page.getByLabel("Alt text").nth(0).fill("First cat")
    await page.getByLabel("Alt text").nth(1).fill("Second cat")
    await page.getByRole("button", { name: "Post it" }).click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)
    const postUrl = page.url()
    await page.locator('article a[href$="/edit"]').first().click()
    await expect(page.getByLabel("Alt text")).toHaveCount(2)
    await expect(page.getByLabel("Alt text").nth(0)).toHaveValue("First cat")
    expect(
      (await new AxeBuilder({ page }).include('[aria-label="Post images"]').analyze()).violations,
    ).toEqual([])
    const firstAltId = await page.getByLabel("Alt text").nth(0).getAttribute("id")
    const firstImageId = firstAltId?.replace("edit-alt-", "")
    const secondHandle = page.getByRole("button", { name: "Reorder second.png", exact: true })
    await secondHandle.focus()
    await page.keyboard.press("Space")
    await expect(secondHandle).toHaveAttribute("aria-pressed", "true")
    await page.keyboard.press("ArrowUp")
    await expect(
      page.getByRole("status").filter({ hasText: "was moved over droppable area" }),
    ).toContainText(`droppable area ${firstImageId}`)
    await page.keyboard.press("Space")
    await expect(page.getByLabel("Alt text").nth(0)).toHaveValue("Second cat")
    await page.getByRole("button", { name: "Remove first.png", exact: true }).click()
    await page.getByLabel("Alt text").fill("Second cat, updated")
    await page
      .getByLabel("Choose images to add")
      .setInputFiles({ name: "third.png", mimeType: "image/png", buffer: VALID_PNG })
    await expect(page.getByLabel("Alt text")).toHaveCount(2)
    await page.getByLabel("Alt text").nth(1).fill("Third cat")
    await page.route("**/media/upload/*", (route) => route.abort("connectionfailed"))
    await page.getByRole("button", { name: "Save changes" }).click()
    await expect(page.getByRole("alert").getByText("Change not saved")).toBeVisible()
    const saved = await context.newPage()
    await saved.goto(postUrl)
    await expect(saved.getByRole("img", { name: "First cat", exact: true })).toBeVisible()
    await expect(saved.getByRole("img", { name: "Second cat", exact: true })).toBeVisible()
    await saved.close()
    await page.unroute("**/media/upload/*")
    await page.getByRole("button", { name: "Save changes" }).click()
    await expect(page).toHaveURL(postUrl)
    await expect(page.getByRole("dialog", { name: "Discard your unsaved changes?" })).toHaveCount(0)
    const gallery = page.getByRole("list", { name: "cats to edit image collection" })
    await expect(gallery.getByRole("img").nth(0)).toHaveAttribute("alt", "Second cat, updated")
    await expect(gallery.getByRole("img").nth(1)).toHaveAttribute("alt", "Third cat")
    await page.reload()
    await expect(gallery.getByRole("img")).toHaveCount(2)
    await expect(gallery.getByRole("img").nth(0)).toHaveAttribute("alt", "Second cat, updated")
    await page.locator('article a[href$="/edit"]').first().click()
    await page.getByRole("button", { name: "Remove second.png", exact: true }).click()
    await page.getByRole("button", { name: "Remove third.png", exact: true }).click()
    await page.getByRole("button", { name: "Save changes" }).click()
    await expect(page.getByRole("alert")).toContainText("Keep at least one image before saving.")
    await page.getByRole("link", { name: "Timeline", exact: true }).click()
    const discard = page.getByRole("dialog", { name: "Discard your unsaved changes?" })
    await expect(discard).toBeVisible()
    await discard.getByRole("button", { name: "Discard changes", exact: true }).click()
    await expect(page).toHaveURL("/")
  })

  test("guards user-provided profile websites", async ({ context, page }) => {
    const { username } = await createVerifiedSession(context)
    await page.goto("/settings/profile")
    await page.locator('[data-hydrated="true"]').waitFor()
    await page.getByLabel("Website").fill("https://example.com/profile")
    await page.getByRole("button", { name: "Save profile" }).click()
    await expect(page.getByText("Profile updated")).toBeVisible()

    await page.goto(`/user/${username}`)
    await page.locator('[data-hydrated="true"]').waitFor()
    const website = page.getByRole("link", { name: /Website/u })
    await expect(website).toHaveAttribute(
      "href",
      "/external?url=https%3A%2F%2Fexample.com%2Fprofile",
    )
    await expect(website).toHaveAttribute("target", "_blank")
    await expect(website).toHaveAttribute("rel", "ugc nofollow noopener noreferrer me")

    await page.setViewportSize({ width: 390, height: 844 })
    await website.click()
    await expect(page.getByRole("dialog", { name: "Open an external link?" })).toBeVisible()
  })

  test("confirms before discarding unfinished composer changes", async ({ context, page }) => {
    await createVerifiedSession(context)
    await page.goto("/posts/new")
    await fillPost(page, "an unfinished post", "draft")

    await page.getByRole("link", { name: "Timeline" }).click()
    const confirmation = page.getByRole("dialog")
    await expect(confirmation).toBeVisible()

    await confirmation.getByRole("button", { name: "Keep editing" }).click()
    await expect(page).toHaveURL(/\/posts\/new$/u)
    await expect(page.getByLabel("Title")).toHaveValue("an unfinished post")

    await page.getByRole("link", { name: "Timeline" }).click()
    await confirmation.getByRole("button", { name: "Discard changes" }).click()
    await expect(page).toHaveURL(/\/$/u)
  })

  test("keeps animated social actions functional with reduced motion", async ({
    context,
    page,
  }) => {
    test.setTimeout(60_000)
    const { username } = await createVerifiedSession(context)
    const postTitle = `motion without the fuss ${username}`
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/posts/new")
    await fillPost(page, postTitle, "testing")
    await page
      .getByRole("textbox", { name: "Text", exact: true })
      .fill("A small post for checking reactions and comments.")
    await page.getByRole("button", { name: "Post it" }).click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)

    const postActions = page.getByRole("navigation", { name: "Post actions" })
    const heart = postActions.getByRole("button", { name: "Heart", exact: true })
    await heart.click()
    await expect(heart).toHaveAttribute("aria-pressed", "true")
    await expect(heart).toContainText("1")

    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await page.goto("/")
    await page.locator('[data-hydrated="true"]').waitFor()
    const timelinePost = page.getByRole("article").filter({
      has: page.getByRole("heading", { name: postTitle }),
    })
    const timelineActions = timelinePost.getByRole("group", {
      name: `Actions for ${postTitle}`,
    })
    const timelineHeart = timelineActions.getByRole("button", { name: "Heart", exact: true })
    await expect(timelineHeart).toHaveAttribute("aria-pressed", "true")
    await timelineHeart.click()
    await expect(timelineHeart).toHaveAttribute("aria-pressed", "false")

    const copyLinkButton = timelineActions.getByRole("button", { name: "Copy link" })
    await copyLinkButton.click()
    await expect(copyLinkButton).toHaveAttribute("data-copied", "true")
    await expect(timelineActions.getByRole("status")).toHaveText("Link copied.")
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toMatch(/\/post\/[a-z0-9]+$/u)

    await timelineActions.getByRole("link", { name: /Comments/u }).click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+#discussion$/u)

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
    await expect(commentInput).toBeVisible({ timeout: 15_000 })
    await commentInput.fill(commentText)
    await page.getByRole("button", { name: "Post comment" }).click()
    const comment = page.getByRole("article").filter({
      has: page.getByText("animated discussion", { exact: true }),
    })
    await expect(comment).toBeVisible()
    await expect(comment.getByText("animated discussion")).toHaveCSS("font-weight", "600")
    await expect(comment.getByRole("link", { name: /Image: A curious cat/u })).toBeVisible()
    await expect(comment.getByText("YouTube embed")).toHaveCount(0)
    await expect(comment.locator("iframe")).toHaveCount(0)
    expect(commentImageRequests).toEqual([])
    await expect(comment.getByText("Sending…")).toHaveCount(0)

    await comment.getByRole("button", { name: "Delete comment" }).click()
    const confirmation = page.getByRole("dialog", { name: "Delete this comment?" })
    await confirmation.getByRole("button", { name: "Delete comment" }).click()
    await expect(comment).toHaveCount(0)
    await expect(page.getByText("No comments yet")).toBeVisible()
  })

  test("accepts dropped images and normalizes incorrect browser metadata", async ({
    context,
    page,
  }) => {
    await createVerifiedSession(context)
    await page.goto("/posts/new")
    await selectFormat(page, "Images")
    await fillPost(page, "the extension is lying", "testing")

    const dropzone = page.getByRole("region", { name: "Image dropzone" })
    await expect(dropzone).toBeVisible()
    await expect(page.getByRole("button", { name: "Browse images" })).toBeVisible()
    const dataTransfer = await page.evaluateHandle(
      ({ bytes }) => {
        const transfer = new DataTransfer()
        transfer.items.add(
          new File([Uint8Array.from(bytes)], "actually-a-png.jpg", { type: "image/jpeg" }),
        )
        return transfer
      },
      { bytes: Array.from(VALID_PNG) },
    )
    await dropzone.dispatchEvent("drop", { dataTransfer })
    await dataTransfer.dispose()

    await expect(
      page.getByRole("button", { name: "View actually-a-png.png full size" }),
    ).toBeVisible()
    await page.getByLabel("Alt text").fill("A tiny valid PNG with misleading metadata")
    await page.getByRole("button", { name: "Post it" }).click()

    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)
    await expect(page.getByRole("heading", { name: "the extension is lying" })).toBeVisible()
    await expect(
      page.getByRole("img", { name: "A tiny valid PNG with misleading metadata" }),
    ).toBeVisible()
  })

  test("converts a rotated JPEG above the sanitizer pixel limit to an upright WebP", async ({
    context,
    page,
  }) => {
    await createVerifiedSession(context)
    await page.goto("/posts/new")
    await selectFormat(page, "Images")
    await fillPost(page, "a big sideways photo", "photos")

    // A 2400 x 1000 JPEG (2.4 megapixels) whose EXIF orientation 6 makes it upright at 1000 x 2400.
    const jpeg = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(2400, 1000)
      const drawing = canvas.getContext("2d")
      if (!drawing) throw new Error("Canvas rendering is unavailable.")
      drawing.fillStyle = "#e8735a"
      drawing.fillRect(0, 0, 2400, 1000)
      const encoded = new Uint8Array(
        await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 })).arrayBuffer(),
      )
      const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]
      const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, 0, 0, 0, 0]
      const exif = [0xff, 0xe1, 0, payload.length + 2, ...payload]
      return [...encoded.slice(0, 2), ...exif, ...encoded.slice(2)]
    })

    const uploadResponse = page.waitForResponse(
      (response) =>
        response.url().includes("/media/upload/") && response.request().method() === "PUT",
    )
    await page.getByLabel("Choose images to upload").setInputFiles({
      name: "sideways.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(jpeg),
    })
    await page.getByLabel("Alt text").fill("A coral photo standing upright")
    await page.getByRole("button", { name: "Post it" }).click()

    const upload = await uploadResponse
    expect(upload.request().headers()["content-type"]).toBe("image/webp")
    expect(upload.status()).toBe(200)
    expect(await upload.json()).toMatchObject({ status: "ready", width: 1000, height: 2400 })
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)
    await expect(page.getByRole("img", { name: "A coral photo standing upright" })).toBeVisible()
  })

  test("posts text and images and recovers failed image and video uploads", async ({
    context,
    page,
  }) => {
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
    page.on("response", async (response) => {
      if (response.status() < 400) return
      errorResponses.push(
        `${response.status().toString()} ${response.url()}: ${(await response.text()).slice(0, 500)}`,
      )
    })
    await createVerifiedSession(context)

    await page.goto("/posts/new")
    await expect(page.getByRole("heading", { name: "Make a post" })).toBeVisible()
    await fillPost(page, "look at this little guy", "art")
    await page
      .getByRole("textbox", { name: "Text", exact: true })
      .fill("found this earlier and had to put it somewhere")
    await page.getByRole("button", { name: "Post it" }).click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)
    await expect(page.getByRole("heading", { name: "look at this little guy" })).toBeVisible()
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    expect(requestFailures).toEqual([])
    expect(errorResponses).toEqual([])

    await page.goto("/posts/new")
    await selectFormat(page, "Images")
    await fillPost(page, "two extremely important cats", "cats")
    await page.getByLabel("Choose images to upload").setInputFiles([
      { name: "cat-a.png", mimeType: "image/png", buffer: VALID_PNG },
      { name: "cat-b.png", mimeType: "image/png", buffer: VALID_PNG },
    ])
    const altTextInputs = page.getByLabel("Alt text")
    await altTextInputs.nth(0).fill("A small orange cat sitting on a blanket")
    await altTextInputs.nth(1).fill("A gray cat looking directly at the camera")
    const firstComposerImage = page.getByRole("button", {
      name: "View cat-a.png full size",
    })
    await firstComposerImage.click()
    const composerImageViewer = page.getByRole("dialog", {
      name: "Selected image viewer",
    })
    await expect(
      composerImageViewer
        .getByRole("group", { name: "1 of 2" })
        .getByRole("img", { name: "A small orange cat sitting on a blanket" }),
    ).toBeVisible()
    await expect(composerImageViewer.getByRole("button", { name: "Zoom in" })).toBeVisible()
    await composerImageViewer.getByRole("button", { name: "Next" }).click()
    await expect(
      composerImageViewer
        .getByRole("group", { name: "2 of 2" })
        .getByRole("img", { name: "A gray cat looking directly at the camera" }),
    ).toBeVisible()
    await composerImageViewer.getByRole("button", { name: "Close" }).click()
    await expect(composerImageViewer).toBeHidden()
    await expect(firstComposerImage).toBeFocused()
    const imagePostButton = page.getByRole("button", { name: "Post it" })
    await expect(imagePostButton).toBeEnabled({ timeout: 30_000 })
    await imagePostButton.click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u)
    await expect(page.getByRole("heading", { name: "two extremely important cats" })).toBeVisible()
    const postUrl = page.url()
    const imageCollection = page.getByRole("list", {
      name: "two extremely important cats image collection",
    })
    await expect(imageCollection.getByRole("img")).toHaveCount(2)
    // The masonry gallery is a grid with three columns at desktop width.
    await expect
      .poll(() =>
        imageCollection.evaluate(
          (element) => getComputedStyle(element).gridTemplateColumns.split(" ").length,
        ),
      )
      .toBe(3)
    await expect(page.getByRole("navigation", { name: "Choose an image" })).toHaveCount(0)
    await expect(page.getByText("2 images", { exact: true })).toBeVisible()
    await expect(page.getByRole("link", { name: "0 comments" })).toBeVisible()

    const secondImageTrigger = imageCollection.getByRole("button", {
      name: "Expand image 2 of 2",
    })
    await secondImageTrigger.click()
    const imageViewer = page.getByRole("dialog", {
      name: "two extremely important cats image viewer",
    })
    await expect(imageViewer).toBeVisible()
    await expect(
      imageViewer
        .getByRole("group", { name: "2 of 2" })
        .getByRole("img", { name: "A gray cat looking directly at the camera" }),
    ).toBeVisible()
    await imageViewer.getByRole("button", { name: "Previous" }).click()
    await expect(
      imageViewer
        .getByRole("group", { name: "1 of 2" })
        .getByRole("img", { name: "A small orange cat sitting on a blanket" }),
    ).toBeVisible()
    await imageViewer.getByRole("button", { name: "Close" }).click()
    await expect(imageViewer).toBeHidden()
    await expect(secondImageTrigger).toBeFocused()

    const galleryLayout = page.getByRole("group", { name: "Gallery layout" })
    await expect(galleryLayout.getByRole("button", { name: "Masonry layout" })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await galleryLayout.getByRole("button", { name: "Image browser layout" }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get("layout")).toBe("browser")
    await expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("0")
    await expect(page.getByRole("navigation", { name: "Choose an image" })).toBeVisible()
    await expect(page.getByText("Image 1 of 2")).toBeVisible()
    await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled()
    await page.getByRole("button", { name: "Next" }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("1")
    await expect(page.getByText("Image 2 of 2")).toBeVisible()
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled()
    await page.getByRole("button", { name: "Previous" }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("0")

    await page.getByRole("link", { name: "Show image 2 of 2" }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get("image")).toBe("1")
    await expect(
      page.getByRole("img", { name: "A gray cat looking directly at the camera" }),
    ).toBeVisible()

    await galleryLayout.getByRole("button", { name: "Masonry layout" }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get("layout")).toBe("masonry")
    await expect(imageCollection).toBeVisible()
    await expect(page.getByRole("navigation", { name: "Choose an image" })).toHaveCount(0)

    await page.setViewportSize({ width: 390, height: 844 })
    await expect
      .poll(() =>
        imageCollection.evaluate(
          (element) => getComputedStyle(element).gridTemplateColumns.split(" ").length,
        ),
      )
      .toBe(2)
    await page.setViewportSize({ width: 1280, height: 720 })

    await page.goto(`${postUrl}?image=1`)
    await expect(page.getByRole("navigation", { name: "Choose an image" })).toBeVisible()
    await expect(
      page.getByRole("img", { name: "A gray cat looking directly at the camera" }),
    ).toBeVisible()
    await expect(page.getByRole("list", { name: /image collection/u })).toHaveCount(0)

    await page.goto("/posts/new")
    await selectFormat(page, "Images")
    await fillPost(page, "the whole camera roll", "gallery")
    await page.getByLabel("Choose images to upload").setInputFiles(
      generateN(20).map((number) => ({
        name: `gallery-${number.toString().padStart(2, "0")}.png`,
        mimeType: "image/png",
        buffer: VALID_PNG,
      })),
    )
    await expect(
      page.getByRole("button", { name: /View gallery-\d+\.png full size/u }),
    ).toHaveCount(20)
    const longGalleryPostButton = page.getByRole("button", { name: "Post it" })
    await expect(longGalleryPostButton).toBeEnabled({ timeout: 30_000 })
    await longGalleryPostButton.click()
    await expect(page).toHaveURL(/\/post\/[a-z0-9]+$/u, { timeout: 30_000 })
    await expect(page.getByRole("heading", { name: "the whole camera roll" })).toBeVisible()
    const longGallery = page.getByRole("list", { name: /image collection/u })
    await expect(longGallery.locator("img")).toHaveCount(20)
    await page.mouse.move(0, 0)
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0)
    await longGallery.getByRole("button").nth(9).scrollIntoViewIfNeeded()
    const quickActions = page.getByRole("navigation", { name: "Quick post actions" })
    await expect(quickActions).toBeVisible()
    await quickActions.getByRole("link", { name: "Comments 0" }).click()
    await expect(page).toHaveURL(/#discussion$/u)
    await expect(quickActions).toHaveCount(0)
    await expect(page.getByRole("navigation", { name: "Post actions" })).toBeVisible()

    await page.goto("/posts/new")
    await selectFormat(page, "Images")
    await fillPost(page, "this upload should recover", "testing")
    await page.getByLabel("Choose images to upload").setInputFiles({
      name: "broken.png",
      mimeType: "image/png",
      buffer: Buffer.from("this is not a PNG"),
    })
    await expect(page.getByText("Couldn’t prepare broken.png")).toBeVisible()
    await expect(page.getByLabel("Alt text")).toHaveCount(0)
    await expect(page).toHaveURL(/\/posts\/new$/u)

    await page.route("https://upload.videodelivery.net/**", (route) =>
      route.abort("connectionfailed"),
    )
    await page.goto("/posts/new")
    await selectFormat(page, "Video")
    await fillPost(page, "weekend video", "video")
    await page.getByLabel("Choose a video to upload").setInputFiles({
      name: "weekend.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex"),
    })
    await page.getByRole("button", { name: "Post it" }).click()
    await expect(page.getByRole("alert").getByText("Couldn’t post this")).toBeVisible({
      timeout: 30_000,
    })
    await expect(page).toHaveURL(/\/posts\/new$/u)
  })
})
