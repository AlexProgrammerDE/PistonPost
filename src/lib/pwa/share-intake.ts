import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { IMAGE_UPLOAD_MIME_TYPES, MAX_IMAGE_UPLOAD_BYTES } from "@/lib/uploads/image-upload-policy"
import { parseUrl } from "@/lib/url"

export const MAX_SHARED_FILES = 20
export const MAX_SHARED_BYTES = 50 * 1024 * 1024
export const SHARE_RETENTION_MS = 60 * 60 * 1000
export const MAX_PENDING_SHARES = 3
export const MAX_SHARED_TITLE_LENGTH = 100

/**
 * Shortens a shared title to the stored limit without splitting an emoji or other grapheme. Apps
 * often share a full page title, so a long one should not make the whole share fail.
 */
export function truncateSharedTitle(title: string, maxLength = MAX_SHARED_TITLE_LENGTH) {
  if (title.length <= maxLength) return title
  const ellipsis = "…"
  let truncated = ""
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
    title,
  )) {
    if (truncated.length + segment.length + ellipsis.length > maxLength) break
    truncated += segment
  }
  return `${truncated.trimEnd()}${ellipsis}`
}

const sharedFileSchema = Schema.instanceOf(File).check(
  Schema.makeFilter(
    (file) =>
      (file.size > 0 &&
        file.size <= MAX_IMAGE_UPLOAD_BYTES &&
        (IMAGE_UPLOAD_MIME_TYPES.some((type) => type === file.type) ||
          (file.type === "" && /\.(?:jpe?g|png|gif|webp|avif)$/iu.test(file.name)))) ||
      "Share JPEG, PNG, GIF, WebP, or AVIF images no larger than 15 MB each.",
  ),
)

export const sharedContentSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMaxLength(MAX_SHARED_TITLE_LENGTH)).pipe(
    Schema.withDecodingDefaultType(Effect.sync(() => "" as const)),
  ),
  text: Schema.String.check(Schema.isMaxLength(10_000)).pipe(
    Schema.withDecodingDefaultType(Effect.sync(() => "" as const)),
  ),
  url: Schema.String.check(Schema.isMaxLength(2048))
    .check(
      Schema.makeFilter((value) => {
        if (!value) return true
        return Option.exists(parseUrl(value), (url) => ["http:", "https:"].includes(url.protocol))
      }),
    )
    .pipe(Schema.withDecodingDefaultType(Effect.sync(() => "" as const))),
  files: sharedFileSchema
    .pipe(Schema.Array, Schema.mutable)
    .check(Schema.isMaxLength(MAX_SHARED_FILES))
    .pipe(Schema.withDecodingDefaultType(Effect.sync(() => []))),
})
  .check(
    Schema.makeFilter(
      (value) =>
        value.files.reduce((size, file) => size + file.size, 0) <= MAX_SHARED_BYTES ||
        "Share no more than 50 MB at a time.",
    ),
  )
  .check(
    Schema.makeFilter(
      (value) =>
        Boolean(value.title || value.text || value.url || value.files.length > 0) ||
        "There is nothing to share.",
    ),
  )
  .check(
    Schema.makeFilter(
      (value) =>
        [value.text, value.url].filter(Boolean).join("\n\n").length <= 10_000 ||
        "Shared text and links must fit within 10,000 characters.",
    ),
  )

export type SharedContent = (typeof sharedContentSchema)["Type"]

export const pendingShareSchema = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  ownerId: Schema.NullOr(Schema.String),
  createdAt: Schema.Finite,
  content: sharedContentSchema,
})
export type PendingShare = (typeof pendingShareSchema)["Type"]

export function sharedText(content: SharedContent) {
  return [content.text, content.url].filter(Boolean).join("\n\n")
}

export function isShareAvailable(share: PendingShare, userId: string | null, now: number) {
  return (
    share.createdAt <= now &&
    now - share.createdAt < SHARE_RETENTION_MS &&
    (share.ownerId === null || share.ownerId === userId)
  )
}
