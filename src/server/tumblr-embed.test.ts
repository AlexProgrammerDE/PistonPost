import { describe, expect, mock } from "bun:test"

import { Effect, Exit } from "effect"
import { FetchHttpClient } from "effect/http"

import { effectTest } from "@/tests/effect-test"
import { type TestFetch, withFetch } from "@/tests/fetch-layer"
import { failedRequest } from "@/tests/run-test-effect"

import { resolveTumblrEmbedHref } from "./tumblr-embed"

/** Sends the program's HTTP requests to a test fetch function. It needs `FetchHttpClient.layer`. */
const httpClient = { layer: FetchHttpClient.layer }

/** Runs `resolveTumblrEmbedHref` with its HTTP requests sent to a test fetch function. */
function resolve({
  fetch,
  ...input
}: Parameters<typeof resolveTumblrEmbedHref>[0] & { readonly fetch: TestFetch }) {
  return resolveTumblrEmbedHref(input).pipe(withFetch(fetch))
}

const sourceUrl =
  "https://staff.tumblr.com/post/699744158019190784/this-is-not-a-drill-our-new-user-guidelines"
const embedHref =
  "https://embed.tumblr.com/embed/post/t:0aY0xL2Fi1OFJg4YxpmegQ/699744158019190784/v2"

function oEmbedResponse(html: string, status = 200) {
  return Response.json(
    { html },
    {
      status,
      headers: { "Content-Type": "application/json" },
    },
  )
}

describe("Tumblr embed resolver", () => {
  effectTest(
    "returns only the validated Tumblr embed href",
    () =>
      Effect.gen(function* () {
        const request = mock((_input: URL | RequestInfo, _init?: RequestInit) =>
          Promise.resolve(
            oEmbedResponse(
              `<div class="tumblr-post" data-href="${embedHref}"><a href="${sourceUrl}">Post</a></div><script src="https://assets.tumblr.com/post.js"></script>`,
            ),
          ),
        )

        const href = yield* resolve({ url: sourceUrl, fetch: request })
        expect(href).toBe(embedHref)
        expect(request).toHaveBeenCalledTimes(1)
        const [input, init] = request.mock.calls[0] ?? []
        const requestedUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input?.url
        expect(requestedUrl).toContain("https://www.tumblr.com/oembed/1.0?url=")
        expect(new Headers(init?.headers).get("Accept")).toBe("application/json")
      }),
    httpClient,
  )

  effectTest(
    "rejects mismatched posts and untrusted embed hosts",
    () =>
      Effect.gen(function* () {
        const responses = [
          oEmbedResponse(
            '<div data-href="https://embed.tumblr.com/embed/post/t:safe/123456789/v2"></div>',
          ),
          oEmbedResponse(
            '<div data-href="https://embed.tumblr.com.example/embed/post/t:safe/699744158019190784/v2"></div>',
          ),
        ]

        const exits = yield* Effect.forEach(
          responses,
          (response) =>
            Effect.exit(resolve({ url: sourceUrl, fetch: () => Promise.resolve(response) })),
          { concurrency: "unbounded" },
        )
        for (const exit of exits) expect(Exit.isFailure(exit)).toBeTrue()
      }),
    httpClient,
  )

  effectTest(
    "wraps invalid inputs and provider failures",
    () =>
      Effect.gen(function* () {
        const exits = yield* Effect.all(
          [
            Effect.exit(resolve({ url: "https://example.com/post/1", fetch: globalThis.fetch })),
            Effect.exit(
              resolve({
                url: sourceUrl,
                fetch: () => failedRequest(new Error("nope")),
              }),
            ),
            Effect.exit(
              resolve({
                url: sourceUrl,
                fetch: () => Promise.resolve(new Response("unavailable", { status: 503 })),
              }),
            ),
          ],
          { concurrency: "unbounded" },
        )

        for (const exit of exits) expect(Exit.isFailure(exit)).toBeTrue()
      }),
    httpClient,
  )
})
