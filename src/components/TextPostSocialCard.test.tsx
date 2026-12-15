import { describe, expect } from "bun:test"

import { Effect } from "effect"
import { render } from "takumi-js"

import { SOCIAL_IMAGE_HEIGHT, SOCIAL_IMAGE_WIDTH } from "@/lib/seo"
import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { TextPostSocialCard } from "./TextPostSocialCard"

describe("TextPostSocialCard", () => {
  effectTest("renders a complete PNG with safely bounded user text", () =>
    Effect.gen(function* () {
      const image = yield* Effect.promise(() =>
        render(
          <TextPostSocialCard
            title={`A <tiny> post ${"a".repeat(100)}`}
            excerpt="This should stay useful without looking like a marketing banner."
            authorName="Alex & friends"
            authorUsername="alex"
            publishedAt={utcDate("2026-07-15T12:00:00.000Z")}
          />,
          { width: SOCIAL_IMAGE_WIDTH, height: SOCIAL_IMAGE_HEIGHT },
        ),
      )

      expect(image.byteLength).toBeGreaterThan(10_000)
      expect(Array.from(image.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    }),
  )
})
