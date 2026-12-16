import { describe, expect } from "bun:test"

import { Deferred, Effect } from "effect"

import { startQuery } from "@/lib/route-effect"
import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import { failedRequest, runTestPromise } from "@/tests/run-test-effect"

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
      return failedRequest(new Error("unavailable"))
    },
  }
}

describe("router query client", () => {
  effectTest("a loader leaves its pending prefetch under QueryClient cancellation", () =>
    Effect.gen(function* () {
      const client = createClient()
      const queryKey = ["prefetch"]
      const finish = yield* Deferred.make<string>()
      let request: AbortSignal | undefined
      yield* startQuery(() =>
        client.query({
          queryKey,
          queryFn: ({ signal }) => {
            request = signal
            return finish.pipe(Deferred.await, runTestPromise)
          },
        }),
      )
      expect(client.isFetching({ queryKey })).toBe(1)
      expect(request?.aborted).toBe(false)
      yield* Effect.promise(() => client.cancelQueries({ queryKey }))
      expect(request?.aborted).toBe(true)
      yield* Deferred.succeed(finish, "late result")
      expect(client.getQueryData<string>(queryKey)).toBeUndefined()
    }),
  )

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
