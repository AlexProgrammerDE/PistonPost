import { Clock, Duration, Effect, Fiber, Number as EffectNumber, Option, Schema } from "effect"

import { DEFAULT_VIDEO_THUMBNAIL_TIMESTAMP_PCT } from "@/lib/video-thumbnail"

import { MAX_VIDEO_DURATION_SECONDS } from "./video-upload-policy"

const VIDEO_THUMBNAIL_CANDIDATE_PERCENTAGES = [0.1, 0.25, 0.5, 0.7, 0.85] as const
const VIDEO_THUMBNAIL_SAMPLE_WIDTH = 160
const VIDEO_THUMBNAIL_ANALYSIS_TIMEOUT_MS = 8000

/** The video could not be prepared. The message tells the author what to do. */
export class VideoPreparationError extends Schema.TaggedError<
  VideoPreparationError,
  { readonly brand: unique symbol }
>()("VideoPreparationError", { message: Schema.String }) {}

const UNREADABLE = "This video could not be read. Try exporting it again."

function preparationFailed(message: string) {
  return VideoPreparationError.make({ message })
}

export type VideoThumbnailFrame = {
  readonly data: Uint8ClampedArray
  readonly width: number
  readonly height: number
}

export type VideoThumbnailCandidate = {
  readonly timestampPct: number
  readonly frame: VideoThumbnailFrame
}

export function scoreVideoThumbnailFrame({ data, width, height }: VideoThumbnailFrame) {
  const pixelCount = EffectNumber.clamp(width * height, {
    minimum: 0,
    maximum: Math.floor(data.length / 4),
  })
  if (pixelCount === 0 || width <= 0 || height <= 0) return 0

  const previousRow = new Float64Array(width)
  let luminanceSum = 0
  let luminanceSquaredSum = 0
  let saturationSum = 0
  let edgeSum = 0
  let edgeCount = 0
  let darkPixelCount = 0
  let lightPixelCount = 0
  let midtonePixelCount = 0

  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const offset = pixel * 4
    const red = data[offset] ?? 0
    const green = data[offset + 1] ?? 0
    const blue = data[offset + 2] ?? 0
    const luminance = (54 * red + 183 * green + 19 * blue) / 256
    const column = pixel % width

    luminanceSum += luminance
    luminanceSquaredSum += luminance * luminance
    saturationSum += Math.max(red, green, blue) - Math.min(red, green, blue)
    if (luminance <= 24) darkPixelCount += 1
    else if (luminance >= 240) lightPixelCount += 1
    else midtonePixelCount += 1

    if (column > 0) {
      const previousOffset = offset - 4
      const previousLuminance =
        (54 * (data[previousOffset] ?? 0) +
          183 * (data[previousOffset + 1] ?? 0) +
          19 * (data[previousOffset + 2] ?? 0)) /
        256
      edgeSum += Math.abs(luminance - previousLuminance)
      edgeCount += 1
    }
    if (pixel >= width) {
      edgeSum += Math.abs(luminance - (previousRow[column] ?? 0))
      edgeCount += 1
    }
    previousRow[column] = luminance
  }

  const meanLuminance = luminanceSum / pixelCount
  const variance = Math.max(0, luminanceSquaredSum / pixelCount - meanLuminance ** 2)
  const contrast = Math.sqrt(variance)
  const averageSaturation = saturationSum / pixelCount
  const averageEdge = edgeCount > 0 ? edgeSum / edgeCount : 0
  const darkFraction = darkPixelCount / pixelCount
  const lightFraction = lightPixelCount / pixelCount
  const midtoneFraction = midtonePixelCount / pixelCount
  const usableExposure = Math.max(0.05, 1 - darkFraction * 0.95 - lightFraction * 0.65)

  return (
    (contrast * 1.4 + averageEdge * 1.2 + averageSaturation * 0.3 + midtoneFraction * 20) *
    usableExposure
  )
}

export function selectBestVideoThumbnailCandidate(candidates: readonly VideoThumbnailCandidate[]) {
  let bestTimestampPct = DEFAULT_VIDEO_THUMBNAIL_TIMESTAMP_PCT
  let bestScore = Number.NEGATIVE_INFINITY

  for (const candidate of candidates) {
    const centralityPenalty = Math.abs(candidate.timestampPct - 0.5)
    const score = scoreVideoThumbnailFrame(candidate.frame) - centralityPenalty
    if (score > bestScore) {
      bestScore = score
      bestTimestampPct = candidate.timestampPct
    }
  }

  return bestTimestampPct
}

export function validateVideoDuration(durationSeconds: number) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return Effect.fail(preparationFailed(UNREADABLE))
  }
  if (durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
    return Effect.fail(preparationFailed("Choose a video no longer than 10 minutes."))
  }
  return Effect.succeed(durationSeconds)
}

/** Waits for a video element event. It fails on a media error or after `timeoutMs`. */
function waitForVideoEvent(
  video: HTMLVideoElement,
  eventName: "loadedmetadata" | "seeked",
  timeoutMs: number,
) {
  return Effect.callback<undefined, VideoPreparationError>((resume) => {
    const handleEvent = () => {
      resume(Effect.undefined)
    }
    const handleError = () => {
      resume(Effect.fail(preparationFailed("The browser could not inspect this video.")))
    }
    video.addEventListener(eventName, handleEvent)
    video.addEventListener("error", handleError)
    return Effect.sync(() => {
      video.removeEventListener(eventName, handleEvent)
      video.removeEventListener("error", handleError)
    })
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () => Effect.fail(preparationFailed("Video thumbnail analysis timed out.")),
    }),
  )
}

function seekVideo(video: HTMLVideoElement, time: number, timeoutMs: number) {
  return Effect.suspend(() => {
    if (Math.abs(video.currentTime - time) < 0.001 && video.readyState >= 2) return Effect.void
    // Listen before seeking, so a fast seek is not missed.
    return waitForVideoEvent(video, "seeked", timeoutMs).pipe(
      Effect.forkScoped,
      Effect.tap(() =>
        Effect.sync(() => {
          video.currentTime = time
        }),
      ),
      Effect.flatMap(Fiber.join),
      Effect.scoped,
    )
  })
}

/** A detached video element that plays the file, removed again when the scope closes. */
function openVideo(file: File) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const video = document.createElement("video")
      const objectUrl = URL.createObjectURL(file)
      video.preload = "auto"
      video.muted = true
      video.playsInline = true
      video.src = objectUrl
      return { video, objectUrl }
    }),
    ({ video, objectUrl }) =>
      Effect.sync(() => {
        video.removeAttribute("src")
        video.load()
        URL.revokeObjectURL(objectUrl)
      }),
  )
}

/** Reads the video's duration and picks a thumbnail time from a few sampled frames. */
export const prepareVideoForUpload = Effect.fn("VideoPreparation.prepare")(
  function* (file: File) {
    const { video } = yield* openVideo(file)
    const startedAt = yield* Clock.currentTimeMillis
    const deadline = startedAt + VIDEO_THUMBNAIL_ANALYSIS_TIMEOUT_MS
    if (video.readyState < 1) {
      yield* waitForVideoEvent(video, "loadedmetadata", VIDEO_THUMBNAIL_ANALYSIS_TIMEOUT_MS)
    }

    const durationSeconds = yield* validateVideoDuration(video.duration)
    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      return yield* preparationFailed(UNREADABLE)
    }

    const scale = Math.min(1, VIDEO_THUMBNAIL_SAMPLE_WIDTH / video.videoWidth)
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) {
      return {
        durationSeconds,
        thumbnailTimestampPct: DEFAULT_VIDEO_THUMBNAIL_TIMESTAMP_PCT,
      }
    }

    const candidates: VideoThumbnailCandidate[] = []
    for (const timestampPct of VIDEO_THUMBNAIL_CANDIDATE_PERCENTAGES) {
      const remainingTime = deadline - (yield* Clock.currentTimeMillis)
      if (remainingTime <= 0) break
      const time = Math.min(durationSeconds - 0.001, durationSeconds * timestampPct)
      // Frame sampling stays ordered so browsers can seek through the local file efficiently.
      const sampled = yield* seekVideo(video, Math.max(0, time), remainingTime).pipe(
        Effect.andThen(
          Effect.try({
            try: () => {
              context.drawImage(video, 0, 0, canvas.width, canvas.height)
              return context.getImageData(0, 0, canvas.width, canvas.height)
            },
            catch: () => preparationFailed(UNREADABLE),
          }),
        ),
        Effect.option,
      )
      if (Option.isNone(sampled)) break
      candidates.push({ timestampPct, frame: sampled.value })
    }

    return {
      durationSeconds,
      thumbnailTimestampPct: selectBestVideoThumbnailCandidate(candidates),
    }
  },
  Effect.scoped,
  // Any other failure reads as an unreadable video.
  Effect.catchDefect(() => Effect.fail(preparationFailed(UNREADABLE))),
)
