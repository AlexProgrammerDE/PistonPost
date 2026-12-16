import { Cause, Clock, Effect, Fiber, FiberSet, Queue } from "effect"
import { Atom } from "effect/reactivity"

import type { PostViewSurface } from "@/domain/post-view"
import { appRuntime } from "@/lib/atom-runtime"
import { isMeaningfulPostExposure } from "@/lib/post-impression"
import { trackPostViews } from "@/server/posts"

const EXPOSURE_DURATION_MS = 500
const BATCH_DELAY_MS = 150
const REPEAT_VIEW_INTERVAL_MS = 60_000
const MAX_BATCH_SIZE = 30
const POST_VIEW_SELECTOR = "[data-post-view-id]"
const OBSERVER_THRESHOLDS = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5]

type ImpressionEvent =
  | { readonly type: "entries"; readonly entries: readonly IntersectionObserverEntry[] }
  | { readonly type: "visibility" }
  | {
      readonly type: "exposure"
      readonly target: Element
      readonly postId: string
      readonly timerId: number
    }
  | { readonly type: "batch" }

const submitPostViews = Effect.fn("PostImpression.submitViews")(function* (
  postIds: readonly string[],
  surface: PostViewSurface,
) {
  const batches = Array.from({ length: Math.ceil(postIds.length / MAX_BATCH_SIZE) }, (_, index) =>
    postIds.slice(index * MAX_BATCH_SIZE, (index + 1) * MAX_BATCH_SIZE),
  )
  yield* Effect.forEach(
    batches,
    (batch) =>
      Effect.tryPromise({
        try: () => trackPostViews({ data: { postIds: batch, surface } }),
        catch: (cause) => new Cause.UnknownError(cause, "Post impression tracking failed"),
      }).pipe(Effect.catch(() => Effect.logDebug("Post impression tracking failed"))),
    { concurrency: "unbounded", discard: true },
  )
})

/**
 * Watches the post cards under a timeline root and records meaningful views for this surface.
 * Exposure and batch delays run as Effect sleeps, so interrupting the program clears them and
 * flushes the pending batch.
 */
export const postImpressionTrackingAtom = Atom.family((_instance: string) =>
  appRuntime.fn(
    Effect.fn("PostImpression.track")(function* ({
      root,
      surface,
      lastViewedAt,
    }: {
      /** The timeline root. The program only looks up the post cards under it. */
      readonly root: { readonly querySelectorAll: (selectors: string) => Iterable<unknown> }
      readonly surface: PostViewSurface
      readonly lastViewedAt: Map<string, number>
    }) {
      const queue = yield* Queue.unbounded<ImpressionEvent>()
      const runEvent = yield* FiberSet.makeRuntime()
      const pendingPostIds = new Set<string>()
      // A timer can fire after a later event cancels it, so each exposure carries its timer id.
      const exposureTimers = new Map<
        Element,
        { readonly id: number; readonly fiber: Fiber.Fiber<void> }
      >()
      let nextTimerId = 0
      let batchTimer: Fiber.Fiber<void> | undefined

      const wasRecentlyViewed = (postId: string) =>
        Effect.gen(function* () {
          const previousViewAt = lastViewedAt.get(postId)
          if (previousViewAt === undefined) return false
          const now = yield* Clock.currentTimeMillis
          return now - previousViewAt < REPEAT_VIEW_INTERVAL_MS
        })

      const startTimer = (event: ImpressionEvent, delay: number) =>
        Effect.sleep(delay).pipe(
          Effect.andThen(Queue.offer(queue, event)),
          Effect.asVoid,
          Effect.forkChild,
        )

      const cancelExposure = (target: Element) =>
        Effect.gen(function* () {
          const timer = exposureTimers.get(target)
          if (timer === undefined) return
          exposureTimers.delete(target)
          yield* Fiber.interrupt(timer.fiber)
        })

      const cancelAllExposures = () =>
        Effect.gen(function* () {
          const timers = Array.from(exposureTimers.values(), (timer) => timer.fiber)
          exposureTimers.clear()
          yield* Effect.forEach(timers, Fiber.interrupt, {
            concurrency: "unbounded",
            discard: true,
          })
        })

      const flush = (stopping = false) =>
        Effect.gen(function* () {
          batchTimer = undefined
          if (pendingPostIds.size === 0) return
          const postIds = Array.from(pendingPostIds)
          pendingPostIds.clear()
          const submission = submitPostViews(postIds, surface).pipe(Effect.uninterruptible)
          if (stopping) yield* submission
          else yield* Effect.forkChild(submission, { startImmediately: true })
        })

      const observer = new IntersectionObserver(
        (entries) => {
          runEvent(Queue.offer(queue, { type: "entries", entries: Array.from(entries) }))
        },
        { threshold: OBSERVER_THRESHOLDS },
      )

      const observePostTargets = () => {
        for (const target of root.querySelectorAll(POST_VIEW_SELECTOR)) {
          if (target instanceof HTMLElement && target.dataset["postViewId"])
            observer.observe(target)
        }
      }

      const handleVisibilityChange = () => {
        runEvent(Queue.offer(queue, { type: "visibility" }))
      }

      if (document.visibilityState === "visible") observePostTargets()
      document.addEventListener("visibilitychange", handleVisibilityChange)

      const handleEntries = Effect.fn("PostImpression.entries")(function* (
        entries: readonly IntersectionObserverEntry[],
      ) {
        for (const entry of entries) {
          const target = entry.target
          const postId = target instanceof HTMLElement ? target.dataset["postViewId"] : undefined
          if (!postId) {
            observer.unobserve(target)
            continue
          }
          if (yield* wasRecentlyViewed(postId)) continue
          if (document.visibilityState !== "visible") {
            yield* cancelExposure(target)
            continue
          }

          const isMeaningful = isMeaningfulPostExposure({
            intersectionHeight: entry.intersectionRect.height,
            isIntersecting: entry.isIntersecting,
            targetHeight: entry.boundingClientRect.height,
          })
          if (!isMeaningful) {
            yield* cancelExposure(target)
            continue
          }
          if (exposureTimers.has(target)) continue

          nextTimerId += 1
          const timerId = nextTimerId
          const fiber = yield* startTimer(
            { type: "exposure", target, postId, timerId },
            EXPOSURE_DURATION_MS,
          )
          exposureTimers.set(target, { id: timerId, fiber })
        }
      })

      const handleExposure = Effect.fn("PostImpression.exposure")(function* (
        target: Element,
        postId: string,
        timerId: number,
      ) {
        if (exposureTimers.get(target)?.id !== timerId) return
        exposureTimers.delete(target)
        if (document.visibilityState !== "visible" || (yield* wasRecentlyViewed(postId))) return
        const now = yield* Clock.currentTimeMillis
        lastViewedAt.set(postId, now)
        pendingPostIds.add(postId)
        if (batchTimer !== undefined) return
        batchTimer = yield* startTimer({ type: "batch" }, BATCH_DELAY_MS)
      })

      const handleEvent = Effect.fn("PostImpression.event")(function* (event: ImpressionEvent) {
        switch (event.type) {
          case "entries": {
            yield* handleEntries(event.entries)
            return
          }
          case "visibility": {
            yield* cancelAllExposures()
            observer.disconnect()
            if (document.visibilityState === "visible") observePostTargets()
            return
          }
          case "exposure": {
            yield* handleExposure(event.target, event.postId, event.timerId)
            return
          }
          case "batch": {
            yield* flush()
          }
        }
      })

      const cleanup = Effect.gen(function* () {
        document.removeEventListener("visibilitychange", handleVisibilityChange)
        observer.disconnect()
        yield* cancelAllExposures()
        if (batchTimer !== undefined) {
          const timer = batchTimer
          batchTimer = undefined
          yield* Fiber.interrupt(timer)
        }
        yield* flush(true)
      })

      return yield* Effect.forever(Queue.take(queue).pipe(Effect.flatMap(handleEvent))).pipe(
        Effect.ensuring(cleanup),
      )
    }, Effect.scoped),
  ),
)
