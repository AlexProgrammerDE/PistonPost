import { describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import type { MediaProviderMetadata } from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"

import { storeRefreshedVideoDownload } from "./video-download"

const downloadUrl = "https://customer-example.cloudflarestream.com/video-one/downloads/default.mp4"

const mediaId = "media-1"

const setup = Effect.fn(function* (providerMetadata: MediaProviderMetadata) {
  const db = yield* TestSqlite
  db.insert(schema.user).values(createUser()).run()
  db.insert(schema.mediaAssets)
    .values({
      id: mediaId,
      ownerId: "test-user",
      kind: "video",
      provider: "stream",
      status: "ready",
      streamUid: "video-one",
      originalFilename: "clip.mp4",
      mimeType: "video/mp4",
      byteSize: 128,
      providerMetadata,
    })
    .run()
  return db
})

function storedMetadata(db: TestSqlite["Service"]) {
  return db
    .select({ providerMetadata: schema.mediaAssets.providerMetadata })
    .from(schema.mediaAssets)
    .where(eq(schema.mediaAssets.id, mediaId))
    .get()?.providerMetadata
}

describe("refreshed video download storage", () => {
  effectTest(
    "keeps a ready download that a webhook stored after the request read the row",
    () =>
      Effect.gen(function* () {
        // The request read the row before the webhook finished, so its refresh is older.
        const db = yield* setup({
          streamState: "ready",
          streamDownloadStatus: "ready",
          streamDownloadUrl: downloadUrl,
        })

        yield* storeRefreshedVideoDownload(mediaId, { streamDownloadStatus: "inprogress" })

        expect(storedMetadata(db)).toEqual({
          streamState: "ready",
          streamDownloadStatus: "ready",
          streamDownloadUrl: downloadUrl,
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "updates only the download keys and keeps concurrent metadata",
    () =>
      Effect.gen(function* () {
        const db = yield* setup({ thumbnailTimestampPct: 0.5, streamState: "ready" })

        // The request snapshot predates streamState, which must survive the write.
        yield* storeRefreshedVideoDownload(mediaId, {
          thumbnailTimestampPct: 0.5,
          streamDownloadStatus: "inprogress",
        })
        expect(storedMetadata(db)).toEqual({
          thumbnailTimestampPct: 0.5,
          streamState: "ready",
          streamDownloadStatus: "inprogress",
        })

        yield* storeRefreshedVideoDownload(mediaId, {
          streamDownloadStatus: "ready",
          streamDownloadUrl: downloadUrl,
        })
        expect(storedMetadata(db)).toEqual({
          thumbnailTimestampPct: 0.5,
          streamState: "ready",
          streamDownloadStatus: "ready",
          streamDownloadUrl: downloadUrl,
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
