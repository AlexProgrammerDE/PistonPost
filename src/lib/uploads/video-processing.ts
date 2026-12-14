import { type Duration, Effect, Schema } from "effect"

type VideoAssetStatus = { readonly status: string } | undefined

const VIDEO_PROCESSING_ATTEMPTS = 120
const VIDEO_PROCESSING_INTERVAL = "5 seconds"

/** Stream could not process the video, or is still processing it. */
export class VideoProcessingError extends Schema.TaggedError<
  VideoProcessingError,
  { readonly brand: unique symbol }
>()("VideoProcessingError", { message: Schema.String }) {}

/**
 * Polls an uploaded video until Stream finishes processing it. Interrupting the effect stops the
 * wait, so a video the author cancelled while it processed is never posted.
 */
export const waitForVideoProcessing = Effect.fn("VideoProcessing.wait")(function* <E>(
  readStatus: Effect.Effect<VideoAssetStatus, E>,
  {
    attempts = VIDEO_PROCESSING_ATTEMPTS,
    interval = VIDEO_PROCESSING_INTERVAL,
  }: { readonly attempts?: number; readonly interval?: Duration.Input } = {},
) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    // Polling must remain ordered so each check observes the latest Stream state.
    const asset = yield* readStatus
    if (asset?.status === "ready") return undefined
    if (asset?.status === "failed" || asset?.status === "deleted") {
      return yield* VideoProcessingError.make({ message: "The video could not be processed." })
    }
    // The delay is part of the bounded reconciliation protocol.
    yield* Effect.sleep(interval)
  }
  return yield* VideoProcessingError.make({
    message: "The video is still processing. Try posting again in a few minutes.",
  })
})
