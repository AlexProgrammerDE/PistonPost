import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { postViewBindings, recordPostView, type TrackablePost } from "./post-view-tracking"

const post: TrackablePost = {
  id: "post-1",
  type: "images",
  visibility: "public",
}

function setup(
  options: {
    limitedOpens?: boolean
    limitedViews?: boolean
    publishedPost?: TrackablePost | null
  } = {},
) {
  const rateLimitKeys: string[] = []
  const dataPoints: (AnalyticsEngineDataPoint | undefined)[] = []
  const incrementedPostIds: string[] = []
  const lookedUpPostIds: string[] = []

  return {
    dataPoints,
    incrementedPostIds,
    lookedUpPostIds,
    rateLimitKeys,
    dependencies: {
      ...postViewBindings(
        {
          writeDataPoint(dataPoint?: AnalyticsEngineDataPoint) {
            dataPoints.push(dataPoint)
          },
        },
        {
          limit: ({ key }) => {
            rateLimitKeys.push(key)
            const limited = key.startsWith("post-open:")
              ? options.limitedOpens
              : options.limitedViews
            return Promise.resolve({ success: !limited })
          },
        },
      ),
      findPublishedPost(postId: string) {
        lookedUpPostIds.push(postId)
        return Effect.succeed(options.publishedPost === undefined ? post : options.publishedPost)
      },
      incrementViewCount(postId: string) {
        incrementedPostIds.push(postId)
        return Effect.succeed(incrementedPostIds.length)
      },
    },
  }
}

const viewKey = Effect.fn("viewKey")(function* (address: string) {
  const state = setup()
  yield* recordPostView(state.dependencies, { address, postId: post.id, surface: "timeline" })
  expect(state.rateLimitKeys).toHaveLength(1)
  const [key] = state.rateLimitKeys
  expect(key).toMatch(/^post-view:[a-f0-9]{64}$/u)
  return key
})

describe("post view tracking", () => {
  effectTest("records a privacy-safe event for a published post", () =>
    Effect.gen(function* () {
      const state = setup()

      const tracked = yield* recordPostView(state.dependencies, {
        address: "203.0.113.42",
        postId: post.id,
        surface: "timeline",
      })

      expect(tracked).toBe(1)
      expect(state.rateLimitKeys).toHaveLength(1)
      expect(state.rateLimitKeys[0]).toMatch(/^post-view:[a-f0-9]{64}$/u)
      expect(state.rateLimitKeys[0]).not.toContain("203.0.113.42")
      expect(state.dataPoints).toEqual([
        {
          indexes: [post.id],
          blobs: ["post.impression", post.id, post.type, post.visibility, "timeline"],
          doubles: [1],
        },
      ])
      expect(state.incrementedPostIds).toEqual([post.id])
    }),
  )

  effectTest("drops limited views before querying the post", () =>
    Effect.gen(function* () {
      const state = setup({ limitedViews: true })

      const tracked = yield* recordPostView(state.dependencies, {
        address: "203.0.113.42",
        postId: post.id,
        surface: "timeline",
      })

      expect(tracked).toBeNull()
      expect(state.lookedUpPostIds).toEqual([])
      expect(state.dataPoints).toEqual([])
      expect(state.incrementedPostIds).toEqual([])
    }),
  )

  effectTest("does not record views for missing or unpublished posts", () =>
    Effect.gen(function* () {
      const state = setup({ publishedPost: null })

      const tracked = yield* recordPostView(state.dependencies, {
        address: "203.0.113.42",
        postId: "draft-post",
        surface: "timeline",
      })

      expect(tracked).toBeNull()
      expect(state.lookedUpPostIds).toEqual(["draft-post"])
      expect(state.dataPoints).toEqual([])
      expect(state.incrementedPostIds).toEqual([])
    }),
  )

  effectTest("keeps a counted view when Analytics Engine is unavailable", () =>
    Effect.gen(function* () {
      const state = setup()
      // A read-only sink rejects writes synchronously, like an unavailable binding.
      Object.freeze(state.dataPoints)
      const failure = yield* state.dependencies.writeDataPoint({ doubles: [1] }).pipe(Effect.flip)
      expect(failure.operation).toBe("analytics")
      expect(failure.cause).toBeInstanceOf(TypeError)

      const tracked = yield* recordPostView(state.dependencies, {
        address: "203.0.113.42",
        postId: post.id,
        surface: "timeline",
      })

      expect(tracked).toBe(1)
      expect(state.incrementedPostIds).toEqual([post.id])
    }),
  )

  effectTest("records a separate open event for a detail view", () =>
    Effect.gen(function* () {
      const state = setup()

      const tracked = yield* recordPostView(state.dependencies, {
        address: "203.0.113.42",
        postId: post.id,
        surface: "detail",
      })

      expect(tracked).toBe(1)
      expect(state.dataPoints).toEqual([
        {
          indexes: [post.id],
          blobs: ["post.impression", post.id, post.type, post.visibility, "detail"],
          doubles: [1],
        },
        {
          indexes: [post.id],
          blobs: ["post.open", post.id, post.type, post.visibility, "detail"],
          doubles: [1],
        },
      ])
    }),
  )

  effectTest("records a detail open when the aggregate view is rate limited", () =>
    Effect.gen(function* () {
      const state = setup({ limitedViews: true })

      const tracked = yield* recordPostView(state.dependencies, {
        address: "203.0.113.42",
        postId: post.id,
        surface: "detail",
      })

      expect(tracked).toBeNull()
      expect(state.rateLimitKeys).toHaveLength(2)
      expect(state.incrementedPostIds).toEqual([])
      expect(state.dataPoints).toEqual([
        {
          indexes: [post.id],
          blobs: ["post.open", post.id, post.type, post.visibility, "detail"],
          doubles: [1],
        },
      ])
    }),
  )

  describe("viewer address keys", () => {
    effectTest("keeps distinct IPv4 addresses separate", () =>
      Effect.gen(function* () {
        const first = yield* viewKey("203.0.113.42")
        const second = yield* viewKey("203.0.113.43")
        expect(first).not.toBe(second)
      }),
    )

    effectTest("shares one limit across addresses in the same IPv6 /64", () =>
      Effect.gen(function* () {
        const first = yield* viewKey("2001:db8:1234:5678::1")
        const sameNetwork = yield* viewKey("2001:db8:1234:5678:abcd:ef01:2345:6789")
        expect(sameNetwork).toBe(first)
        const uppercase = yield* viewKey("2001:DB8:1234:5678:ffff::")
        expect(uppercase).toBe(first)
      }),
    )

    effectTest("treats compressed and expanded IPv6 forms as the same network", () =>
      Effect.gen(function* () {
        const compressed = yield* viewKey("2001:0db8:0000:0000:0000:0000:0000:0001")
        const expanded = yield* viewKey("2001:db8::1")
        expect(compressed).toBe(expanded)
        const zeroed = yield* viewKey("2001:db8:0:0:1::")
        const shortened = yield* viewKey("2001:db8::1:0:0:0")
        expect(zeroed).toBe(shortened)
      }),
    )

    effectTest("keeps different IPv6 /64 networks separate", () =>
      Effect.gen(function* () {
        const first = yield* viewKey("2001:db8:1234:5678::1")
        const second = yield* viewKey("2001:db8:1234:5679::1")
        expect(first).not.toBe(second)
      }),
    )

    effectTest("keys IPv4-mapped IPv6 addresses as the IPv4 address", () =>
      Effect.gen(function* () {
        const ipv4 = yield* viewKey("203.0.113.42")
        const mapped = yield* viewKey("::ffff:203.0.113.42")
        expect(mapped).toBe(ipv4)
        const hex = yield* viewKey("::FFFF:cb00:712a")
        expect(hex).toBe(ipv4)
        const other = yield* viewKey("::ffff:203.0.113.43")
        expect(other).not.toBe(ipv4)
      }),
    )
  })
})
