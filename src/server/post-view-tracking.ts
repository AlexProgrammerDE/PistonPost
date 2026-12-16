import { Effect, Schema } from "effect"

import type { Database, DatabaseError } from "@/db/database-service"
import type { PostViewSurface } from "@/domain/post-view"

import { clientNetworkKey } from "./client-network"
import type { OperationError } from "./operation"

export type TrackablePost = {
  readonly id: string
  readonly type: "text" | "images" | "video"
  readonly visibility: "public" | "unlisted"
}

type PostViewTrackingDependencies = {
  readonly writeDataPoint: (
    point: AnalyticsEngineDataPoint,
  ) => Effect.Effect<void, PostViewTrackingError>
  readonly findPublishedPost: (
    postId: string,
  ) => Effect.Effect<TrackablePost | null, DatabaseError | OperationError, Database>
  readonly incrementViewCount: (
    postId: string,
  ) => Effect.Effect<number | null, DatabaseError | OperationError, Database>
  readonly limit: (
    key: string,
  ) => Effect.Effect<{ readonly success: boolean }, PostViewTrackingError>
}

type RecordPostViewInput = {
  readonly address: string
  readonly postId: string
  readonly surface: PostViewSurface
}

class PostViewTrackingError extends Schema.TaggedError<
  PostViewTrackingError,
  { readonly brand: unique symbol }
>()("PostViewTrackingError", {
  operation: Schema.Literals(["fingerprint", "rate-limit", "find-post", "increment", "analytics"]),
  cause: Schema.Defect(),
}) {}

function trackingError(operation: PostViewTrackingError["operation"], cause: unknown) {
  return PostViewTrackingError.make({ operation, cause })
}

function createRateLimitKey(kind: "open" | "view", address: string, postId: string) {
  const network = clientNetworkKey(address)
  const input = new TextEncoder().encode(`${kind}\0${network}\0${postId}`)
  return Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", input),
    catch: (cause) => trackingError("fingerprint", cause),
  }).pipe(
    Effect.map((digest) => {
      const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")
      return `post-${kind}:${fingerprint}`
    }),
  )
}

/** Convert Worker binding failures before they reach the tracking workflow. */
export function postViewBindings(
  analytics: Pick<AnalyticsEngineDataset, "writeDataPoint">,
  limiter: Pick<RateLimit, "limit">,
) {
  return {
    limit: (key: string) =>
      Effect.tryPromise({
        try: () => limiter.limit({ key }),
        catch: (cause) => trackingError("rate-limit", cause),
      }),
    writeDataPoint: (point: AnalyticsEngineDataPoint) =>
      Effect.try({
        try: () => {
          analytics.writeDataPoint(point)
        },
        catch: (cause) => trackingError("analytics", cause),
      }),
  }
}

function writeAnalyticsEvent(
  dependencies: PostViewTrackingDependencies,
  post: TrackablePost,
  event: "post.impression" | "post.open",
  surface: PostViewSurface,
) {
  return dependencies
    .writeDataPoint({
      indexes: [post.id],
      blobs: [event, post.id, post.type, post.visibility, surface],
      doubles: [1],
    })
    .pipe(Effect.catch(() => Effect.logDebug("Post view tracking failed")))
}

export const recordPostView = Effect.fn("PostView.record")(
  function* (dependencies: PostViewTrackingDependencies, input: RecordPostViewInput) {
    const viewKey = yield* createRateLimitKey("view", input.address, input.postId)
    const viewRateLimit = yield* dependencies.limit(viewKey)
    const openRateLimit =
      input.surface === "detail"
        ? yield* createRateLimitKey("open", input.address, input.postId).pipe(
            Effect.flatMap(dependencies.limit),
          )
        : null
    if (!viewRateLimit.success && !openRateLimit?.success) return null

    const post = yield* dependencies
      .findPublishedPost(input.postId)
      .pipe(Effect.mapError((cause) => trackingError("find-post", cause)))
    if (!post) return null

    const viewCount = viewRateLimit.success
      ? yield* dependencies.incrementViewCount(post.id).pipe(
          Effect.mapError((cause) => trackingError("increment", cause)),
          Effect.orElseSucceed(() => null),
        )
      : null
    if (viewCount !== null) {
      yield* writeAnalyticsEvent(dependencies, post, "post.impression", input.surface)
    }
    if (openRateLimit?.success) {
      yield* writeAnalyticsEvent(dependencies, post, "post.open", input.surface)
    }

    return viewCount
  },
  Effect.catchCause(() => Effect.succeed(null)),
)
