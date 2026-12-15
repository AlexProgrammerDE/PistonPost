import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"

import { RouterQueryClient } from "./router-query-client"

function createClient() {
  return new RouterQueryClient({
    defaultOptions: { queries: { retry: 3, retryDelay: 0 } },
  })
}

function failingQuery() {
  let calls = 0
  return {
    calls: () => calls,
    queryFn: () => {
      calls += 1
      return Promise.reject(new Error("unavailable"))
    },
  }
}

describe("router query client", () => {
  effectTest("fails a loader read at once instead of using the default retries", () =>
    Effect.gen(function* () {
      const client = createClient()
      const query = failingQuery()

      const failure = yield* rejection(
        // oxlint-disable-next-line typescript/no-deprecated -- Loader reads currently rely on ensureQueryData retry semantics.
        client.ensureQueryData({ queryKey: ["loader"], queryFn: query.queryFn }),
      )
      expect(failure).toEqual(new Error("unavailable"))
      expect(query.calls()).toBe(1)
    }),
  )

  effectTest("keeps a retry policy that the loader read sets", () =>
    Effect.gen(function* () {
      const client = createClient()
      const query = failingQuery()

      const failure = yield* rejection(
        // oxlint-disable-next-line typescript/no-deprecated -- Check the retry override on the loader API itself.
        client.ensureQueryData({ queryKey: ["loader"], queryFn: query.queryFn, retry: 1 }),
      )
      expect(failure).toEqual(new Error("unavailable"))
      expect(query.calls()).toBe(2)
    }),
  )

  effectTest("keeps the default retries for other reads", () =>
    Effect.gen(function* () {
      const client = createClient()
      const query = failingQuery()

      const failure = yield* rejection(
        client.query({ queryKey: ["component"], queryFn: query.queryFn }),
      )
      expect(failure).toEqual(new Error("unavailable"))
      expect(query.calls()).toBe(4)
    }),
  )
})
