import { describe, expect, mock, test } from "bun:test"

import { Effect, Result } from "effect"

import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"

import {
  resolveVideoPlaybackUrl,
  resolveVideoThumbnailSource,
  signStreamDeliveryUrl,
} from "./video-playback"

function videoClient({
  requireSignedURLs = false,
  allowedOrigins = [],
  dashPlaybackUrl = "https://customer-example.cloudflarestream.com/video-id/manifest/video.mpd",
  hlsPlaybackUrl = "https://customer-example.cloudflarestream.com/video-id/manifest/video.m3u8",
}: {
  requireSignedURLs?: boolean
  allowedOrigins?: string[]
  dashPlaybackUrl?: string
  hlsPlaybackUrl?: string
} = {}) {
  return {
    details: () =>
      Promise.resolve({
        id: "video-id",
        requireSignedURLs,
        allowedOrigins,
        dashPlaybackUrl,
        hlsPlaybackUrl,
      }),
    update: mock(() =>
      Promise.resolve({
        id: "video-id",
        requireSignedURLs,
        allowedOrigins: [],
        dashPlaybackUrl,
        hlsPlaybackUrl,
      }),
    ),
    generateToken: mock(() => Promise.resolve("signed.token-value")),
  }
}

describe("video playback URLs", () => {
  effectTest("accepts unrestricted Cloudflare Stream DASH delivery URLs", () =>
    Effect.gen(function* () {
      const url = "https://customer-example.cloudflarestream.com/video-id/manifest/video.mpd"
      const client = videoClient({ dashPlaybackUrl: url })

      const playbackUrl = yield* resolveVideoPlaybackUrl(client)
      expect(playbackUrl).toBe(url)
      expect(client.update).not.toHaveBeenCalled()
      expect(client.generateToken).not.toHaveBeenCalled()
    }),
  )

  effectTest("signs playback for a video that requires signed URLs", () =>
    Effect.gen(function* () {
      // Moderation and author bans make Stream reject the plain video ID URL.
      const client = videoClient({ requireSignedURLs: true })

      const dashUrl = yield* resolveVideoPlaybackUrl(client)
      expect(dashUrl).toBe(
        "https://customer-example.cloudflarestream.com/signed.token-value/manifest/video.mpd",
      )
      const hlsUrl = yield* resolveVideoPlaybackUrl(client, "hls")
      expect(hlsUrl).toBe(
        "https://customer-example.cloudflarestream.com/signed.token-value/manifest/video.m3u8",
      )
    }),
  )

  effectTest("selects native HLS delivery when requested for AirPlay", () =>
    Effect.gen(function* () {
      const url = "https://customer-example.cloudflarestream.com/video-id/manifest/video.m3u8"

      const hlsUrl = yield* resolveVideoPlaybackUrl(videoClient({ hlsPlaybackUrl: url }), "hls")
      expect(hlsUrl).toBe(url)
    }),
  )

  effectTest("clears origin restrictions so Cast receivers can load older videos", () =>
    Effect.gen(function* () {
      const url = "https://customer-example.cloudflarestream.com/video-id/manifest/video.mpd"
      const client = videoClient({
        allowedOrigins: ["post.pistonmaster.net"],
        dashPlaybackUrl: url,
      })

      const playbackUrl = yield* resolveVideoPlaybackUrl(client)
      expect(playbackUrl).toBe(url)
      expect(client.update).toHaveBeenCalledWith({ allowedOrigins: [] })
    }),
  )

  effectTest("rejects playback URLs outside Cloudflare delivery", () =>
    Effect.gen(function* () {
      const result = yield* resolveVideoPlaybackUrl(
        videoClient({ dashPlaybackUrl: "https://example.com/video.mpd" }),
      ).pipe(Effect.result)

      expect(Result.isFailure(result)).toBeTrue()
      if (Result.isFailure(result)) expect(result.failure.operation).toBe("validate")
    }),
  )

  effectTest("maps provider failures to a typed playback error", () =>
    Effect.gen(function* () {
      const result = yield* resolveVideoPlaybackUrl({
        details: () => failedRequest(new Error("provider unavailable")),
        update: () => failedRequest(new Error("unexpected update")),
        generateToken: () => failedRequest(new Error("unexpected token")),
      }).pipe(Effect.result)

      expect(Result.isFailure(result)).toBeTrue()
      if (Result.isFailure(result)) expect(result.failure.operation).toBe("details")
    }),
  )

  effectTest("maps token failures to a typed playback error", () =>
    Effect.gen(function* () {
      const client = videoClient({ requireSignedURLs: true })
      client.generateToken.mockRejectedValue(new Error("no signing key"))
      const result = yield* resolveVideoPlaybackUrl(client).pipe(Effect.result)

      expect(Result.isFailure(result)).toBeTrue()
      if (Result.isFailure(result)) expect(result.failure.operation).toBe("sign")
    }),
  )
})

function thumbnailClient({
  requireSignedURLs = false,
  thumbnail = "https://customer-example.cloudflarestream.com/video-id/thumbnails/thumbnail.jpg",
}: { requireSignedURLs?: boolean; thumbnail?: string } = {}) {
  return {
    details: mock(() =>
      Promise.resolve({
        id: "video-id",
        thumbnail,
        requireSignedURLs,
        duration: 12,
        thumbnailTimestampPct: 0.25,
      }),
    ),
    generateToken: mock(() => Promise.resolve("signed.token-value")),
  }
}

function thumbnailFailure(client: ReturnType<typeof thumbnailClient>) {
  return resolveVideoThumbnailSource(client).pipe(
    Effect.result,
    Effect.map((result) => (Result.isFailure(result) ? result.failure.operation : null)),
  )
}

describe("video thumbnail sources", () => {
  effectTest("returns the plain thumbnail with its timing details", () =>
    Effect.gen(function* () {
      const client = thumbnailClient()

      const resolved = yield* resolveVideoThumbnailSource(client)
      expect(resolved).toEqual({
        source: "https://customer-example.cloudflarestream.com/video-id/thumbnails/thumbnail.jpg",
        durationSeconds: 12,
        timestampPct: 0.25,
      })
      expect(client.generateToken).not.toHaveBeenCalled()
    }),
  )

  effectTest("signs the thumbnail of a video that requires signed URLs", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveVideoThumbnailSource(
        thumbnailClient({ requireSignedURLs: true }),
      )

      expect(resolved.source).toBe(
        "https://customer-example.cloudflarestream.com/signed.token-value/thumbnails/thumbnail.jpg",
      )
    }),
  )

  effectTest("maps a provider details failure to a typed error", () =>
    Effect.gen(function* () {
      const client = thumbnailClient()
      client.details.mockRejectedValue(new Error("provider unavailable"))

      const failure = yield* thumbnailFailure(client)
      expect(failure).toBe("details")
    }),
  )

  effectTest("maps a token failure to a typed error", () =>
    Effect.gen(function* () {
      const client = thumbnailClient({ requireSignedURLs: true })
      client.generateToken.mockRejectedValue(new Error("no signing key"))

      const failure = yield* thumbnailFailure(client)
      expect(failure).toBe("sign")
    }),
  )

  effectTest("rejects a missing or foreign thumbnail URL", () =>
    Effect.gen(function* () {
      const missing = yield* thumbnailFailure(thumbnailClient({ thumbnail: "" }))
      expect(missing).toBe("validate")
      const foreign = yield* thumbnailFailure(
        thumbnailClient({ thumbnail: "https://example.com/thumbnail.jpg" }),
      )
      expect(foreign).toBe("validate")
    }),
  )
})

describe("signed Stream delivery URLs", () => {
  test("replaces the video ID path segment with the token", () => {
    expect(
      signStreamDeliveryUrl(
        "https://customer-example.cloudflarestream.com/video-id/thumbnails/thumbnail.jpg?time=2s",
        "video-id",
        "signed.token-value",
      ),
    ).toBe(
      "https://customer-example.cloudflarestream.com/signed.token-value/thumbnails/thumbnail.jpg?time=2s",
    )
  })

  test("rejects a URL that does not start with the video ID", () => {
    expect(
      signStreamDeliveryUrl(
        "https://customer-example.cloudflarestream.com/other-id/manifest/video.mpd",
        "video-id",
        "signed.token-value",
      ),
    ).toBeNull()
  })
})
