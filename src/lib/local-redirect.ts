import { Option, Schema, SchemaGetter } from "effect"

import { parseUrl } from "./url"

const LOCAL_REDIRECT_BASE_URL = new URL("https://pistonpost.invalid")
const MAX_LOCAL_REDIRECT_LENGTH = 2048
const AUTH_REDIRECT_PATH = "/auth/redirect"

function normalizeLocalRedirect(value: unknown, allowAuthRedirect: boolean): string | undefined {
  if (typeof value !== "string") return undefined

  const candidate = value.trim()
  if (
    candidate.length === 0 ||
    candidate.length > MAX_LOCAL_REDIRECT_LENGTH ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\")
  ) {
    return undefined
  }

  const destination = Option.getOrUndefined(parseUrl(candidate, LOCAL_REDIRECT_BASE_URL))
  if (!destination) return undefined
  if (destination.origin !== LOCAL_REDIRECT_BASE_URL.origin) return undefined
  if (destination.pathname === "/auth" || destination.pathname.startsWith("/auth/")) {
    if (!allowAuthRedirect || destination.pathname !== AUTH_REDIRECT_PATH) return undefined

    const nestedRedirect = destination.searchParams.get("redirectTo")
    if (normalizeLocalRedirect(nestedRedirect, false) === undefined) return undefined
  }

  // Dot segments can collapse "/.//host" into "//host", which a browser reads
  // as a protocol-relative URL to another origin.
  if (destination.pathname.startsWith("//")) return undefined

  return `${destination.pathname}${destination.search}${destination.hash}`
}

export function safeLocalRedirect(value: unknown) {
  return normalizeLocalRedirect(value, true)
}

export const authSearchSchema = Schema.Struct({
  redirectTo: Schema.optional(
    Schema.Unknown.pipe(
      Schema.decodeTo(Schema.UndefinedOr(Schema.String), {
        decode: SchemaGetter.transform(safeLocalRedirect),
        encode: SchemaGetter.passthrough(),
      }),
    ),
  ),
})
