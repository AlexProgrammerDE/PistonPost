import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { normalizeImageUploadMetadata } from "./image-file-normalization"

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe("image file normalization", () => {
  effectTest("repairs a PNG mislabeled as a JPEG", () =>
    Effect.gen(function* () {
      const file = new File([PNG_BYTES], "camera-roll.jpg", {
        type: "image/jpeg",
        lastModified: 123,
      })

      const metadata = yield* normalizeImageUploadMetadata(file)

      expect(metadata).toEqual({ filename: "camera-roll.png", mimeType: "image/png" })
    }),
  )

  effectTest("recognizes each supported signature without trusting browser metadata", () =>
    Effect.gen(function* () {
      const cases = [
        {
          bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
          filename: "photo.bin",
          expectedName: "photo.jpg",
          expectedType: "image/jpeg",
        },
        {
          bytes: new TextEncoder().encode("GIF87a"),
          filename: "reaction.bin",
          expectedName: "reaction.gif",
          expectedType: "image/gif",
        },
        {
          bytes: new TextEncoder().encode("GIF89a"),
          filename: "avatar.gif",
          expectedName: "avatar.gif",
          expectedType: "image/gif",
        },
        {
          bytes: new TextEncoder().encode("RIFF0000WEBP"),
          filename: "sticker.bin",
          expectedName: "sticker.webp",
          expectedType: "image/webp",
        },
        {
          bytes: new Uint8Array([
            0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31, 0x00, 0x00,
            0x00, 0x00, 0x61, 0x76, 0x69, 0x66, 0x6d, 0x69, 0x66, 0x31,
          ]),
          filename: "art.bin",
          expectedName: "art.avif",
          expectedType: "image/avif",
        },
      ]

      const normalized = yield* Effect.forEach(
        cases,
        ({ bytes, filename }) => normalizeImageUploadMetadata(new File([bytes], filename)),
        { concurrency: "unbounded" },
      )

      expect(normalized).toEqual(
        cases.map(({ expectedName, expectedType }) => ({
          filename: expectedName,
          mimeType: expectedType,
        })),
      )
    }),
  )

  effectTest("leaves unrecognized bytes for the server to reject", () =>
    Effect.gen(function* () {
      const file = new File(["not actually an image"], "broken.png", { type: "image/png" })

      const metadata = yield* normalizeImageUploadMetadata(file)
      expect(metadata).toEqual({
        filename: "broken.png",
        mimeType: "image/png",
      })
    }),
  )
})
