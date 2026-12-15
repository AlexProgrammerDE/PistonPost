import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"

import { readTestBody } from "../tests/read-test-body"
import { byteStream } from "./byte-stream"

function streamOf(chunks: readonly unknown[]) {
  return new ReadableStream<unknown>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

describe("byteStream", () => {
  effectTest("passes byte chunks through unchanged", () =>
    Effect.gen(function* () {
      const body = byteStream(streamOf([new Uint8Array([1, 2]), new Uint8Array([3])]))

      const bytes = yield* readTestBody(() => new Response(body).bytes())
      expect(Array.from(bytes)).toEqual([1, 2, 3])
    }),
  )

  effectTest("errors the stream when a chunk is not bytes", () =>
    Effect.gen(function* () {
      const body = byteStream(streamOf([new Uint8Array([1]), "text"]))

      const failure = yield* rejection(new Response(body).bytes())

      expect(failure).toBeInstanceOf(TypeError)
      expect(failure).toHaveProperty("message", "Stream chunk is not a byte array.")
    }),
  )
})
