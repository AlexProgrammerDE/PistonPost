import { Result } from "effect"
import type { ComponentProps } from "react"

import { discordEmbedScript, type DiscordEmbedOptions } from "./discord-embed"
import { encodeJsonText } from "./json-text"
import { mediaImageUrl, parseManagedAvatarMediaId } from "./media-image"

export const SITE_NAME = "PistonPost"
export const SITE_URL = "https://post.pistonmaster.net"
export const SITE_DESCRIPTION =
  "Posts, pictures, videos, and whatever else is worth passing around."
export const SITE_TWITTER_HANDLE = "@AlexProgrammer3"
export const SOCIAL_IMAGE_WIDTH = 1200
export const SOCIAL_IMAGE_HEIGHT = 630

const SEO_TITLE_GRAPHEME_LIMIT = 80
const SEO_TITLE_CODE_POINT_LIMIT = 240
const SEO_DESCRIPTION_CODE_POINT_LIMIT = 480

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
})

type JsonLdPrimitive = string | number | boolean | null
type JsonLdValue = JsonLdPrimitive | JsonLdObject | readonly JsonLdValue[]
export type JsonLdObject = { readonly [key: string]: JsonLdValue | undefined }

export type SeoImage = {
  readonly url: string
  readonly alt: string
  readonly type?: string
  readonly width?: number
  readonly height?: number
}

export type SeoVideo = {
  readonly url: string
  readonly type: string
  readonly width: number
  readonly height: number
}

type SeoOptions = {
  readonly discord?: DiscordEmbedOptions | false
  readonly title: string
  readonly description: string
  readonly path: string
  readonly type?: "website" | "article" | "profile" | "video.other"
  readonly image?: SeoImage
  readonly video?: SeoVideo
  readonly videoDuration?: number
  readonly player?: SeoVideo
  readonly twitterCard: "summary" | "summary_large_image" | "player"
  /** `noindex-follow` keeps a page out of results while crawlers still follow its links. */
  readonly indexing?: "index" | "noindex" | "noindex-follow" | "inherit"
  readonly publishedAt?: string
  readonly modifiedAt?: string
  readonly authorUrl?: string
  readonly profileUsername?: string
  readonly twitterCreator?: string
  readonly jsonLd?: JsonLdObject
}

const defaultImage: SeoImage = {
  url: "/og-default.png",
  alt: "PistonPost",
  type: "image/png",
  width: SOCIAL_IMAGE_WIDTH,
  height: SOCIAL_IMAGE_HEIGHT,
}

export function absoluteUrl(path: string) {
  return new URL(path, `${SITE_URL}/`).toString()
}

function truncateSeoText(value: string, maximumGraphemes: number, maximumCodePoints: number) {
  if (maximumGraphemes <= 0 || maximumCodePoints <= 0) return ""

  const normalized = value
    .normalize("NFC")
    .replaceAll(/\p{Cc}+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
  const accepted: string[] = []
  let codePointCount = 0
  let truncated = false

  for (const { segment } of graphemeSegmenter.segment(normalized)) {
    const segmentCodePoints = Array.from(segment).length
    if (
      accepted.length === maximumGraphemes ||
      codePointCount + segmentCodePoints > maximumCodePoints
    ) {
      truncated = true
      break
    }
    accepted.push(segment)
    codePointCount += segmentCodePoints
  }

  if (!truncated) return accepted.join("")
  // The ellipsis takes one grapheme and one code point, so drop the last segment when either
  // limit has no room left for it.
  if (accepted.length === maximumGraphemes || codePointCount === maximumCodePoints) {
    accepted.pop()
  }
  const text = accepted.join("").trimEnd()
  return text ? `${text}…` : "…"
}

export function truncateTitle(value: string, maximumLength = SEO_TITLE_GRAPHEME_LIMIT) {
  return truncateSeoText(value, maximumLength, SEO_TITLE_CODE_POINT_LIMIT)
}

export function truncateDescription(value: string, maximumLength = 160) {
  return truncateSeoText(value, maximumLength, SEO_DESCRIPTION_CODE_POINT_LIMIT)
}

// Older avatar URLs lack the cache version, and the avatar route redirects them.
// Social crawlers should get the final image URL directly.
export function socialImagePath(url: string) {
  const avatarMediaId = parseManagedAvatarMediaId(url)
  return avatarMediaId ? mediaImageUrl(avatarMediaId, "avatar") : url
}

export function createSeoHead(options: SeoOptions) {
  const title = truncateTitle(options.title)
  const description = truncateDescription(options.description)
  const canonical = absoluteUrl(options.path)
  const image = options.image ?? defaultImage
  const imageUrl = absoluteUrl(socialImagePath(image.url))
  const imageAlt = truncateDescription(image.alt)
  const imageMeta: ComponentProps<"meta">[] = [
    { property: "og:image", content: imageUrl },
    { property: "og:image:secure_url", content: imageUrl },
  ]
  if (image.type) imageMeta.push({ property: "og:image:type", content: image.type })
  if (image.width) {
    imageMeta.push({ property: "og:image:width", content: image.width.toString() })
  }
  if (image.height) {
    imageMeta.push({ property: "og:image:height", content: image.height.toString() })
  }
  imageMeta.push({ property: "og:image:alt", content: imageAlt })

  const meta: ComponentProps<"meta">[] = [
    { title },
    { name: "description", content: description },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:locale", content: "en_US" },
    { property: "og:type", content: options.type ?? "website" },
    { property: "og:url", content: canonical },
    ...imageMeta,
    { name: "twitter:card", content: options.twitterCard },
    { name: "twitter:site", content: SITE_TWITTER_HANDLE },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { name: "twitter:url", content: canonical },
    { name: "twitter:image", content: imageUrl },
    { name: "twitter:image:alt", content: imageAlt },
  ]

  if (options.twitterCreator) {
    meta.push({ name: "twitter:creator", content: options.twitterCreator })
  }

  if (options.type === "video.other") {
    if (options.publishedAt) {
      meta.push({ property: "video:release_date", content: options.publishedAt })
    }
    if (options.videoDuration) {
      meta.push({ property: "video:duration", content: options.videoDuration.toString() })
    }
  } else if (options.type === "article") {
    if (options.publishedAt) {
      meta.push({ property: "article:published_time", content: options.publishedAt })
    }
    if (options.modifiedAt) {
      meta.push({ property: "article:modified_time", content: options.modifiedAt })
    }
    if (options.authorUrl) meta.push({ property: "article:author", content: options.authorUrl })
  }
  if (options.profileUsername) {
    meta.push({ property: "profile:username", content: options.profileUsername })
  }
  if (options.video) {
    const videoUrl = absoluteUrl(options.video.url)
    meta.push(
      { property: "og:video", content: videoUrl },
      { property: "og:video:secure_url", content: videoUrl },
      { property: "og:video:type", content: options.video.type },
      { property: "og:video:width", content: options.video.width.toString() },
      { property: "og:video:height", content: options.video.height.toString() },
    )
  }
  if (options.player) {
    const playerUrl = absoluteUrl(options.player.url)
    meta.push(
      { name: "twitter:player", content: playerUrl },
      { name: "twitter:player:width", content: options.player.width.toString() },
      { name: "twitter:player:height", content: options.player.height.toString() },
    )
  }
  const indexing = options.indexing ?? "index"
  if (indexing === "index") {
    meta.push({
      name: "robots",
      content: "index, follow, max-image-preview:large, max-video-preview:-1, max-snippet:-1",
    })
  } else if (indexing === "noindex") {
    meta.push({ name: "robots", content: "noindex, nofollow" })
  } else if (indexing === "noindex-follow") {
    meta.push({ name: "robots", content: "noindex, follow" })
  }

  const metadata = options.jsonLd && encodeJsonText(options.jsonLd)
  return {
    meta,
    links: [{ rel: "canonical", href: canonical }],
    scripts: [
      ...(metadata && Result.isSuccess(metadata)
        ? [
            {
              type: "application/ld+json",
              children: metadata.success
                .replaceAll("<", String.raw`\u003c`)
                .replaceAll("\u2028", String.raw`\u2028`)
                .replaceAll("\u2029", String.raw`\u2029`),
            },
          ]
        : []),
      ...(options.discord === false || (indexing === "noindex" && !options.discord)
        ? []
        : discordEmbedScript(
            options.discord ?? { title, description, url: canonical, images: [imageUrl] },
          )),
    ],
  }
}
