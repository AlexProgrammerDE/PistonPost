import { expect } from "bun:test"

import { Effect } from "effect"
import { PostHog } from "posthog-js/dist/module.slim"

import { effectTest } from "@/tests/effect-test"

import { makeCaptureBuffer } from "./posthog-client"

effectTest("analytics buffers a bounded burst without waiting for the SDK", () =>
  Effect.gen(function* () {
    const events: string[] = []
    const record = (event: string) => () =>
      Effect.sync(() => {
        events.push(event)
      })
    const buffer = makeCaptureBuffer(2)
    yield* buffer.offer(record("first"))
    yield* buffer.offer(record("second"))
    yield* buffer.offer(record("overflow"))
    expect(events).toEqual([])
    yield* buffer.finish(new PostHog())
    yield* buffer.offer(record("ready"))
    expect(events).toEqual(["first", "second", "ready"])
    const failed = makeCaptureBuffer(1)
    yield* failed.offer(record("pending"))
    yield* failed.finish(null)
    yield* failed.offer(record("disabled"))
    expect(events).toEqual(["first", "second", "ready"])
  }),
)
