import { Option } from "effect"

import { parseUrl } from "@/lib/url"

export function safeNotificationPayload(data: unknown, origin: string) {
  const fallback = {
    title: "PistonPost",
    body: "You have a new notification.",
    url: "/",
    tag: "pistonpost-notification",
  }
  if (!data || typeof data !== "object") return fallback
  const title =
    "title" in data && typeof data.title === "string" && data.title ? data.title : fallback.title
  const body =
    "body" in data && typeof data.body === "string" && data.body ? data.body : fallback.body
  const tag = "tag" in data && typeof data.tag === "string" && data.tag ? data.tag : fallback.tag
  // Keep notification navigation on this origin.
  const candidate =
    "url" in data && typeof data.url === "string"
      ? Option.getOrUndefined(parseUrl(data.url, origin))
      : undefined
  const url =
    candidate?.origin === origin
      ? candidate.pathname + candidate.search + candidate.hash
      : fallback.url
  return { title, body, url, tag }
}
