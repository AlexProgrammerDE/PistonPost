import { afterEach, describe, expect } from "bun:test"

import { Effect } from "effect"

import { createUser } from "@/db/factories"
import * as schema from "@/db/schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "@/db/test-database"
import { mediaImageUrl } from "@/lib/media-image"
import { effectTest } from "@/tests/effect-test"

import { isManagedUserAvatar } from "./avatar-policy"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []

afterEach(() => {
  for (const database of databases) database.$client.close()
  databases.length = 0
})

function setupAvatar(status: "pending" | "ready" = "ready") {
  const database = createMigratedTestDatabase()
  const user = createUser()
  const mediaId = crypto.randomUUID()
  databases.push(database)

  database.insert(schema.user).values(user).run()
  database
    .insert(schema.profiles)
    .values({
      userId: user.id,
      username: "test-user",
      normalizedUsername: "test-user",
      avatarMediaId: mediaId,
    })
    .run()
  database
    .insert(schema.mediaAssets)
    .values({
      id: mediaId,
      ownerId: user.id,
      kind: "avatar",
      provider: "r2",
      status,
      r2Key: `users/${user.id}/avatars/${mediaId}/checksum`,
      originalFilename: "avatar.png",
      mimeType: "image/png",
      byteSize: 128,
      width: 128,
      height: 128,
    })
    .run()

  return { database, userId: user.id, mediaId }
}

describe("managed avatar policy", () => {
  effectTest("accepts only the user's active, ready Cloudflare-backed avatar", () =>
    Effect.gen(function* () {
      const { database, userId, mediaId } = setupAvatar()

      const ownAvatar = yield* isManagedUserAvatar(userId, mediaImageUrl(mediaId, "avatar")).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(ownAvatar).toBeTrue()
      const tracker = yield* isManagedUserAvatar(userId, "https://tracker.example/pixel.png").pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(tracker).toBeFalse()
      const dataUrl = yield* isManagedUserAvatar(userId, "data:image/png;base64,AAAA").pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(dataUrl).toBeFalse()
      const resized = yield* isManagedUserAvatar(
        userId,
        `${mediaImageUrl(mediaId, "avatar")}&width=32`,
      ).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(resized).toBeFalse()
      const otherUser = yield* isManagedUserAvatar(
        "another-user",
        mediaImageUrl(mediaId, "avatar"),
      ).pipe(Effect.provide(testDatabaseLayer(database)))
      expect(otherUser).toBeFalse()
    }),
  )

  effectTest("rejects an avatar until its upload is ready", () =>
    Effect.gen(function* () {
      const { database, userId, mediaId } = setupAvatar("pending")

      const managed = yield* isManagedUserAvatar(userId, mediaImageUrl(mediaId, "avatar")).pipe(
        Effect.provide(testDatabaseLayer(database)),
      )
      expect(managed).toBeFalse()
    }),
  )
})
