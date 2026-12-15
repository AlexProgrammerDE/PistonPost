import { Option } from "effect"

import { SITE_URL } from "./seo"
import { parseUrl } from "./url"

export const MAX_USER_GENERATED_URL_LENGTH = 2048

export type UserGeneratedLinkRelationship = "me"

const siteUrl = new URL(SITE_URL)

export function safeUserGeneratedUrl(value: string) {
  if (!value || value.length > MAX_USER_GENERATED_URL_LENGTH) return ""

  return Option.match(parseUrl(value, siteUrl), {
    onNone: () => "",
    onSome: (url) =>
      url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
        ? value
        : "",
  })
}

export function isExternalUserGeneratedUrl(value: string) {
  return Option.match(parseUrl(value, siteUrl), {
    onNone: () => false,
    onSome: (url) => url.protocol === "mailto:" || url.origin !== siteUrl.origin,
  })
}

export function safeExternalUserGeneratedUrl(value: string) {
  const safeUrl = safeUserGeneratedUrl(value)
  if (!safeUrl || !isExternalUserGeneratedUrl(safeUrl)) return null
  return new URL(safeUrl, siteUrl).toString()
}

export function externalLinkDestination(value: string) {
  return Option.match(parseUrl(value, siteUrl), {
    onNone: () => "another site",
    onSome: (url) =>
      url.protocol === "mailto:"
        ? "your email app"
        : url.hostname.replace(/^www\./u, "") || "another site",
  })
}

export function externalLinkWarningPath(value: string) {
  const search = new URLSearchParams({ url: value })
  return `/external?${search.toString()}`
}

export function userGeneratedLinkRel(
  external: boolean,
  relationship?: UserGeneratedLinkRelationship,
) {
  return ["ugc", ...(external ? ["nofollow", "noopener", "noreferrer"] : []), relationship]
    .filter((value) => value !== undefined)
    .join(" ")
}
