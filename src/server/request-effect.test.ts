import { describe, expect, test } from "bun:test"

import { Context, Deferred, Effect, Layer } from "effect"

import { effectTest } from "@/tests/effect-test"

import { routeHandler } from "./request-effect"
import { waitUntilEffect } from "./server-function-failure"

class Greeting extends Context.Service<Greeting, string>()(
  "pistonpost/server/request-effect.test/Greeting",
) {}

describe("server route handlers", () => {
  test("answer with the program's response", async () => {
    const handler = routeHandler(({ request }: { request: Request }) =>
      Effect.succeed(new Response(request.method)),
    )
    const response = await handler({ request: new Request("https://example.test") })
    expect(await response.text()).toBe("GET")
  })

  test("stop the program when the request is cancelled", async () => {
    const controller = new AbortController()
    let finished = false
    const handler = routeHandler((_arguments: { readonly request: Request }) =>
      Effect.never.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            finished = true
          }),
        ),
        Effect.as(new Response("unreachable")),
      ),
    )
    const pending = handler({
      request: new Request("https://example.test", { signal: controller.signal }),
    })
    controller.abort()
    const result = await pending.then(() => "resolved").catch(() => "rejected")
    expect(result).toBe("rejected")
    expect(finished).toBeTrue()
  })

  effectTest(
    "background work keeps the calling program's services",
    () =>
      Effect.gen(function* () {
        const background: Promise<unknown>[] = []
        const executionContext = {
          waitUntil: (promise: Promise<unknown>) => {
            background.push(promise)
          },
        }
        const done = yield* Deferred.make<string>()
        yield* waitUntilEffect(
          executionContext,
          Effect.gen(function* () {
            const greeting = yield* Greeting
            yield* Deferred.succeed(done, greeting)
          }),
        )
        const greeted = yield* Deferred.await(done)
        expect(greeted).toBe("hello")
        expect(background).toHaveLength(1)
      }),
    { layer: Layer.succeed(Greeting)("hello") },
  )
})
