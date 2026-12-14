import { describe, expect, mock } from "bun:test"

import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"

import { effectTest } from "@/tests/effect-test"

import { fetchExternalImage } from "./media.external-image.$postId"

/** Follows a source through a test HTTP client that answers by URL. */
function follow(source: string, routes: Record<string, Response>) {
  const respond = mock((url: URL) => routes[url.href] ?? new Response(null, { status: 404 }))
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => HttpClientResponse.fromWeb(request, respond(url))),
  )
  const response = fetchExternalImage(source).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
  )
  return { response, respond }
}

const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })

describe("external image source", () => {
  effectTest("follows relative redirects to proxyable image hosts", () =>
    Effect.gen(function* () {
      const { response, respond } = follow("https://images.example/a.png", {
        "https://images.example/a.png": redirect("/b.png"),
        "https://images.example/b.png": new Response("image", {
          headers: { "content-type": "image/png" },
        }),
      })
      const source = yield* response
      expect(source?.status).toBe(200)
      expect(source?.headers["content-type"]).toBe("image/png")
      expect(respond).toHaveBeenCalledTimes(2)
    }),
  )

  effectTest("stops at redirects to hosts the proxy must not reach", () =>
    Effect.gen(function* () {
      const { response, respond } = follow("https://images.example/a.png", {
        "https://images.example/a.png": redirect("http://127.0.0.1/secret.png"),
      })
      const source = yield* response
      expect(source).toBeNull()
      expect(respond).toHaveBeenCalledTimes(1)
    }),
  )

  effectTest("gives up after three redirects", () =>
    Effect.gen(function* () {
      const { response, respond } = follow("https://images.example/0", {
        "https://images.example/0": redirect("/1"),
        "https://images.example/1": redirect("/2"),
        "https://images.example/2": redirect("/3"),
        "https://images.example/3": redirect("/4"),
      })
      const source = yield* response
      expect(source).toBeNull()
      expect(respond).toHaveBeenCalledTimes(4)
    }),
  )
})
