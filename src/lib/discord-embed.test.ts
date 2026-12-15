import { describe, expect, test } from "bun:test"
import assert from "node:assert/strict"

import { ComponentType } from "discord-api-types/v10"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createDiscordEmbed, discordEmbedScript, serializeDiscordEmbed } from "./discord-embed"
import { parseDiscordEmbedPayload } from "./discord-embed-payload.testing"

describe("Discord component embeds", () => {
  test("keeps compact image cards to a small linked heading and media", () => {
    const card = createDiscordEmbed({
      title: "Gallery",
      description: "@alice · Image 1 of 70",
      url: "https://example.com/post/42?image=0",
      images: ["https://example.com/art.jpg"],
      layout: "compact",
    })
    expect(card?.components.map((component) => component.type)).toEqual([
      ComponentType.TextDisplay,
      ComponentType.MediaGallery,
    ])
    const text = card?.components[0]
    expect(text?.type === ComponentType.TextDisplay && text.content).toBe(
      "**[Gallery](https://example.com/post/42?image=0)**\n@alice · Image 1 of 70",
    )
  })

  test("omits repeated text and actions from image-only continuation links", () => {
    const card = createDiscordEmbed({
      title: "Gallery",
      description: "This should not repeat",
      url: "https://example.com/post/42?image=1",
      images: ["https://example.com/second.jpg"],
      links: [{ label: "Author", url: "https://example.com/alice" }],
      layout: "media",
    })
    expect(card?.components).toEqual([
      {
        type: ComponentType.MediaGallery,
        items: [{ media: { url: "https://example.com/second.jpg" } }],
      },
    ])
    expect(
      createDiscordEmbed({ title: "Empty", url: "https://example.com", layout: "media" }),
    ).toBeUndefined()
    expect(
      createDiscordEmbed({
        title: "Invalid",
        url: "https://example.com",
        images: ["javascript:alert(1)"],
        layout: "media",
      }),
    ).toBeUndefined()
  })

  effectTest("renders current page data and link-only actions", () =>
    Effect.gen(function* () {
      const scripts = discordEmbedScript({
        title: "A new post",
        description: "By Alice",
        url: "https://example.com/post/42",
        links: [{ label: "Author", url: "https://example.com/user/alice" }],
        images: ["https://example.com/art.png"],
      })
      const payload = yield* parseDiscordEmbedPayload(scripts[0]?.children ?? "")
      expect(payload.component.type).toBe(ComponentType.Container)
      expect(payload.component.components[0]?.content).toContain("A new post")
      expect(payload.component.components[0]?.content).toContain("By Alice")
      expect(payload.component.components[1]?.items?.[0]?.media.url).toBe(
        "https://example.com/art.png",
      )
      expect(payload.component.components.at(-1)?.components).toEqual([
        { type: 2, style: 5, label: "View page", url: "https://example.com/post/42" },
        { type: 2, style: 5, label: "Author", url: "https://example.com/user/alice" },
      ])
    }),
  )

  effectTest("escapes script terminators without changing the JSON data", () =>
    Effect.gen(function* () {
      const [script] = discordEmbedScript({
        title: "</script><script>alert(1)</script>",
        url: "https://example.com",
      })
      expect(script?.children ?? "").not.toContain("<")
      expect(
        (yield* parseDiscordEmbedPayload(script?.children ?? "")).component.components[0]?.content,
      ).toContain("script")
    }),
  )

  test("keeps Unicode and long media URLs within the serialized byte limit", () => {
    const card = createDiscordEmbed({
      title: "🌍".repeat(200),
      description: "🌍</script>".repeat(1000),
      url: "https://example.com",
      images: Array.from(
        { length: 20 },
        (_, index) => `https://example.com/${index}/${"x".repeat(1900)}.png`,
      ),
      links: Array.from({ length: 5 }, (_, index) => ({
        label: "🌍".repeat(80),
        url: `https://example.com/${index}/${"x".repeat(450)}`,
      })),
    })
    expect(card).toBeDefined()
    assert.ok(card, "Expected a component embed")
    expect(new TextEncoder().encode(serializeDiscordEmbed(card)).byteLength).toBeLessThanOrEqual(
      3000,
    )
    const gallery = card.components.find(
      (component) => component.type === ComponentType.MediaGallery,
    )
    if (gallery?.type === ComponentType.MediaGallery)
      expect(gallery.items.length).toBeLessThanOrEqual(4)
  })

  test("shortens text at grapheme boundaries", () => {
    const family = "👨‍👩‍👧"
    const card = createDiscordEmbed({
      title: family.repeat(130),
      description: `${family}é`.repeat(400),
      url: "https://example.com",
      layout: "compact",
    })
    const text = card?.components[0]
    const content = text?.type === ComponentType.TextDisplay ? text.content : ""
    const [heading = "", description = ""] = content.split("\n")

    expect(heading).toBe(`**[${family.repeat(119)}…](https://example.com/)**`)
    expect(description).toMatch(/^(?:👨‍👩‍👧|é)+…$/u)
  })

  effectTest("rejects unsafe URLs and omits invalid media and buttons", () =>
    Effect.gen(function* () {
      expect(discordEmbedScript({ title: "Private", url: "javascript:alert(1)" })).toEqual([])
      expect(
        discordEmbedScript({ title: "Private", url: "https://user:password@example.com" }),
      ).toEqual([])
      const [script] = discordEmbedScript({
        title: "Safe",
        url: "https://example.com",
        images: ["file:///tmp/image.png"],
        links: [{ label: "Bad", url: "javascript:alert(1)" }],
      })
      expect(
        (yield* parseDiscordEmbedPayload(script?.children ?? "")).component.components,
      ).toHaveLength(2)
    }),
  )
})
