import { DateTime, Option } from "effect"

import type { PublicAtomFeedRecord } from "@/db/atom-feed-read-model"

import { postMarkdownToPlainText } from "./markdown"
import { SITE_DESCRIPTION, SITE_NAME, truncateDescription } from "./seo"
import { escapeXml } from "./xml"

function absoluteXmlUrl(origin: string, path: string) {
  return escapeXml(new URL(path, `${origin}/`).toString())
}

/** The newest update time as an ISO string. An empty feed uses the Unix epoch. */
function feedUpdatedAt(records: readonly PublicAtomFeedRecord[]) {
  let latest = 0
  for (const record of records) latest = Math.max(latest, record.updatedAt.getTime())
  return DateTime.make(latest).pipe(
    Option.getOrElse(() => DateTime.fromEpochSeconds(0)),
    DateTime.formatIso,
  )
}

function feedSummary(record: PublicAtomFeedRecord) {
  const text = record.textContent ? postMarkdownToPlainText(record.textContent) : ""
  if (text) return truncateDescription(text, 400)
  const kind = record.type === "images" ? "Image post" : record.type === "video" ? "Video" : "Post"
  return `${kind} by ${record.author.name}.`
}

function feedEntry(origin: string, record: PublicAtomFeedRecord) {
  const postUrl = absoluteXmlUrl(origin, `/post/${encodeURIComponent(record.id)}`)
  const authorUrl = absoluteXmlUrl(
    origin,
    `/user/${encodeURIComponent(record.author.normalizedUsername)}`,
  )
  return `  <entry>
    <id>${postUrl}</id>
    <title type="text">${escapeXml(record.title)}</title>
    <link rel="alternate" type="text/html" href="${postUrl}" />
    <published>${record.publishedAt.toISOString()}</published>
    <updated>${record.updatedAt.toISOString()}</updated>
    <author>
      <name>${escapeXml(record.author.name)}</name>
      <uri>${authorUrl}</uri>
    </author>
    <summary type="text">${escapeXml(feedSummary(record))}</summary>
  </entry>`
}

export function buildAtomFeedXml(origin: string, records: readonly PublicAtomFeedRecord[]) {
  const feedUrl = absoluteXmlUrl(origin, "/feed.xml")
  const siteUrl = absoluteXmlUrl(origin, "/")
  const entries = records.map((record) => feedEntry(origin, record)).join("\n")
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
  <id>${feedUrl}</id>
  <title type="text">${escapeXml(`${SITE_NAME} latest posts`)}</title>
  <subtitle type="text">${escapeXml(SITE_DESCRIPTION)}</subtitle>
  <link rel="self" type="application/atom+xml" href="${feedUrl}" />
  <link rel="alternate" type="text/html" href="${siteUrl}" />
  <updated>${feedUpdatedAt(records)}</updated>${entries ? `\n${entries}` : ""}
</feed>
`
}
