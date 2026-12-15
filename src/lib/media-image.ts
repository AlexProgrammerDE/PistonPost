import { Number as EffectNumber, Option } from "effect"

import { decodeUriComponent } from "./url"

export type MediaImageVariant = "avatar" | "feed" | "detail" | "thumbnail" | "og"
export type ResponsiveMediaImageVariant = "avatar" | "feed" | "detail"
export type MediaImageAnimation = "auto" | "still"

export type MediaImageDimensions = {
  readonly id: string
  readonly width: number | null
  readonly height: number | null
}

export type MediaImageSource = {
  readonly src: string
  readonly width: number
  readonly height: number
}

export const AVATAR_IMAGE_SIZE = 256
export const SOCIAL_MEDIA_IMAGE_MAX_SIZE = 2400
export const MEDIA_IMAGE_CACHE_VERSIONS: Readonly<Record<MediaImageVariant, number>> = {
  avatar: 1,
  feed: 1,
  detail: 1,
  thumbnail: 1,
  og: 3,
}

export const AVATAR_IMAGE_WIDTHS: readonly number[] = [40, 80, 160, 256]
export const FEED_IMAGE_WIDTHS: readonly number[] = [480, 768, 1280]
export const DETAIL_IMAGE_WIDTHS: readonly number[] = [768, 1280, 1920, 2400]
export const GALLERY_THUMBNAIL_WIDTHS: readonly number[] = [96, 192, 320]
export const RESPONSIVE_MEDIA_WIDTHS: readonly number[] = Array.from(
  new Set([
    ...AVATAR_IMAGE_WIDTHS,
    ...FEED_IMAGE_WIDTHS,
    ...DETAIL_IMAGE_WIDTHS,
    ...GALLERY_THUMBNAIL_WIDTHS,
  ]),
).toSorted(EffectNumber.Order)

const responsiveMediaWidthSet: ReadonlySet<number> = new Set(RESPONSIVE_MEDIA_WIDTHS)
const managedAvatarPathPattern =
  /^\/media\/image\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/avatar$/u
const responsiveVariantLimits: Record<
  ResponsiveMediaImageVariant,
  { readonly width: number; readonly height: number }
> = {
  avatar: { width: AVATAR_IMAGE_SIZE, height: AVATAR_IMAGE_SIZE },
  feed: { width: 1280, height: 1280 },
  detail: { width: 2400, height: 2400 },
}

export function fitMediaDimensions(
  image: Pick<MediaImageDimensions, "width" | "height">,
  maximumWidth: number,
  maximumHeight: number,
) {
  if (
    !image.width ||
    !image.height ||
    image.width < 1 ||
    image.height < 1 ||
    maximumWidth < 1 ||
    maximumHeight < 1
  ) {
    return undefined
  }

  const scale = Math.min(1, maximumWidth / image.width, maximumHeight / image.height)
  return {
    width: Math.max(1, Math.floor(image.width * scale)),
    height: Math.max(1, Math.floor(image.height * scale)),
  }
}

export function mediaImageUrl(
  mediaId: string,
  variant: MediaImageVariant,
  width?: number,
  animation: MediaImageAnimation = "auto",
) {
  const path = `/media/image/${encodeURIComponent(mediaId)}/${variant}`
  const search = new URLSearchParams()
  search.set("v", MEDIA_IMAGE_CACHE_VERSIONS[variant].toString())
  if (width !== undefined) search.set("width", width.toString())
  if (animation === "still") search.set("animation", animation)
  return `${path}?${search.toString()}`
}

export function parseManagedAvatarMediaId(source: string) {
  if (!source.startsWith("/media/image/")) return undefined
  const url = new URL(source, "https://pistonpost.invalid")
  const searchKeys = Array.from(url.searchParams.keys())
  if (searchKeys.some((key) => key !== "v") || searchKeys.filter((key) => key === "v").length > 1) {
    return undefined
  }
  const version = url.searchParams.get("v")
  if (version !== null && !/^\d+$/u.test(version)) return undefined
  return managedAvatarPathPattern.exec(url.pathname)?.[1]
}

export function parseResponsiveMediaWidth(value: string | null) {
  if (value === null) return undefined
  if (!/^\d+$/u.test(value)) return null

  const width = Number(value)
  return responsiveMediaWidthSet.has(width) ? width : null
}

export function parseMediaImageAnimation(value: string | null): MediaImageAnimation | null {
  if (value === null) return "auto"
  return value === "still" ? value : null
}

/**
 * Formats that can hold animation. Stickers and memes exported from chat apps are often animated
 * WebP or APNG. Keeping animation on a still image changes nothing, since that is the transform
 * default.
 */
const ANIMATABLE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/gif",
  "image/webp",
  "image/png",
])

export function shouldPreserveMediaImageAnimation(
  mimeType: string,
  variant: MediaImageVariant,
  animation: MediaImageAnimation,
) {
  return (
    ANIMATABLE_IMAGE_TYPES.has(mimeType) &&
    variant !== "thumbnail" &&
    variant !== "og" &&
    animation !== "still"
  )
}

export function isResponsiveMediaImageVariant(
  variant: MediaImageVariant,
): variant is ResponsiveMediaImageVariant {
  return variant === "avatar" || variant === "feed" || variant === "detail"
}

export function isMediaImageVariantAllowed(
  kind: "image" | "video" | "avatar",
  variant: MediaImageVariant,
) {
  return kind === "avatar" ? variant === "avatar" : kind === "image" && variant !== "avatar"
}

export function responsiveMediaImageMaxWidth(
  image: Pick<MediaImageDimensions, "width" | "height">,
  variant: ResponsiveMediaImageVariant,
) {
  const limits = responsiveVariantLimits[variant]
  if (variant === "avatar") return limits.width
  if (!image.width || !image.height || image.width < 1 || image.height < 1) return 0

  return Math.min(
    image.width,
    limits.width,
    Math.floor((limits.height * image.width) / image.height),
  )
}

export function createMediaImageSources(
  image: MediaImageDimensions,
  variant: ResponsiveMediaImageVariant,
  widths: readonly number[],
  animation: MediaImageAnimation = "auto",
): readonly MediaImageSource[] {
  const maxWidth = responsiveMediaImageMaxWidth(image, variant)
  if (maxWidth < 1 || !image.width || !image.height) return []
  const sourceWidth = image.width
  const sourceHeight = image.height

  const requested = Array.from(new Set(widths)).filter((width) =>
    responsiveMediaWidthSet.has(width),
  )
  const fitting = requested.filter((width) => width <= maxWidth).toSorted(EffectNumber.Order)
  const sources = fitting.map((width) => ({
    src: mediaImageUrl(image.id, variant, width, animation),
    width,
    height: Math.max(1, Math.round((sourceHeight * width) / sourceWidth)),
  }))

  // When a requested width is larger than this image allows, offer the variant at its largest size
  // instead. Without it, a 736px image would top out at the 480px candidate on a sharp screen.
  const largestFitting = fitting.at(-1) ?? 0
  if (requested.some((width) => width > maxWidth) && maxWidth > largestFitting) {
    sources.push({
      src: mediaImageUrl(image.id, variant, undefined, animation),
      width: maxWidth,
      height: Math.max(1, Math.round((sourceHeight * maxWidth) / sourceWidth)),
    })
  }
  return sources
}

export function createMediaImageSrcSet(
  image: MediaImageDimensions,
  variant: ResponsiveMediaImageVariant,
  widths: readonly number[],
  animation: MediaImageAnimation = "auto",
) {
  const sources = createMediaImageSources(image, variant, widths, animation)
  return sources.length > 0
    ? sources.map((source) => `${source.src} ${source.width.toString()}w`).join(", ")
    : undefined
}

export function createManagedAvatarSources(
  source: string,
  animation: MediaImageAnimation = "auto",
) {
  if (!source.startsWith("/media/image/")) return undefined

  const url = new URL(source, "https://pistonpost.invalid")
  const match = /^\/media\/image\/([^/]+)\/avatar$/u.exec(url.pathname)
  if (!match?.[1]) return undefined
  const searchKeys = Array.from(url.searchParams.keys())
  if (searchKeys.some((key) => key !== "v")) return undefined
  const mediaId = Option.getOrUndefined(decodeUriComponent(match[1]))
  if (mediaId === undefined) return undefined

  return AVATAR_IMAGE_WIDTHS.map((width) => ({
    src: mediaImageUrl(mediaId, "avatar", width, animation),
    width,
    height: width,
  }))
}

export function createManagedAvatarSrcSet(source: string, animation: MediaImageAnimation = "auto") {
  return createManagedAvatarSources(source, animation)
    ?.map((candidate) => `${candidate.src} ${candidate.width.toString()}w`)
    .join(", ")
}
