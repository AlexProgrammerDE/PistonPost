import { describe, expect } from "bun:test"
import assert from "node:assert/strict"

import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { migratedTestDatabaseLayer, TestSqlite } from "@/db/test-database"
import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { decodeStreamWebhookPayload, storeStreamWebhookState } from "./stream-webhook"

const downloadUrl = "https://customer-example.cloudflarestream.com/video-one/downloads/default.mp4"
const mediaId = "00000000-0000-4000-8000-000000000001"
const finalizedAt = utcDate("2026-01-01T00:00:00.000Z")

const payload = Effect.fn(function* (state: string, readyToStream: boolean) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    uid: "video-one",
    readyToStream,
    status: { state },
    duration: 2.5,
    size: 2048,
    input: { width: 640, height: 360 },
  })
  const decoded = decodeStreamWebhookPayload(body)
  if (!decoded) assert.fail("The test payload did not decode.")
  return decoded
})

const setup = Effect.gen(function* () {
  const db = yield* TestSqlite
  db.insert(schema.user).values(createUser()).run()
  db.insert(schema.mediaAssets)
    .values({
      id: mediaId,
      ownerId: "test-user",
      kind: "video",
      provider: "stream",
      status: "processing",
      streamUid: "video-one",
      originalFilename: "clip.mp4",
      mimeType: "video/mp4",
      byteSize: 128,
      providerMetadata: { streamState: "inprogress" },
    })
    .run()
  const row = () =>
    db
      .select({
        status: schema.mediaAssets.status,
        providerMetadata: schema.mediaAssets.providerMetadata,
      })
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, mediaId))
      .get()
  return { db, row }
})

describe("Stream webhook state", () => {
  effectTest(
    "keeps a download link that was stored after the webhook read the asset",
    () =>
      Effect.gen(function* () {
        const { db, row } = yield* setup
        db.update(schema.mediaAssets)
          .set({
            providerMetadata: { streamDownloadStatus: "ready", streamDownloadUrl: downloadUrl },
          })
          .where(eq(schema.mediaAssets.id, mediaId))
          .run()

        const ready = yield* payload("ready", true)
        yield* storeStreamWebhookState(
          { id: mediaId, status: "processing" },
          ready,
          "ready",
          finalizedAt,
        )

        expect(row()).toEqual({
          status: "ready",
          providerMetadata: {
            streamDownloadStatus: "ready",
            streamDownloadUrl: downloadUrl,
            streamState: "ready",
          },
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )

  effectTest(
    "does not revive an asset that cleanup deleted after the webhook read it",
    () =>
      Effect.gen(function* () {
        const { db, row } = yield* setup
        db.update(schema.mediaAssets)
          .set({ status: "deleted", deletedAt: finalizedAt })
          .where(eq(schema.mediaAssets.id, mediaId))
          .run()

        const ready = yield* payload("ready", true)
        const updated = yield* storeStreamWebhookState(
          { id: mediaId, status: "processing" },
          ready,
          "ready",
          finalizedAt,
        )

        expect(updated).toEqual([])
        expect(row()?.status).toBe("deleted")
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
