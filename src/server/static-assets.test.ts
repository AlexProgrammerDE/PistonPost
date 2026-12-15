import { describe, expect, it } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { readTestBody } from "../tests/read-test-body"
import { missingStaticAssetResponse } from "./static-assets"

describe("missingStaticAssetResponse", () => {
  effectTest("returns a non-cacheable response for missing asset paths", () =>
    Effect.gen(function* () {
      const response = missingStaticAssetResponse(
        new Request("https://post.pistonmaster.net/assets/missing.js"),
      )

      expect(response?.status).toBe(404)
      expect(response?.headers.get("Cache-Control")).toBe("no-store")
      expect(response?.headers.get("Content-Type")).toBe("text/plain; charset=utf-8")
      const body = response === null ? null : yield* readTestBody(() => response.text())
      expect(body).toBe("Asset not found.")
    }),
  )

  it("does not intercept application routes", () => {
    expect(
      missingStaticAssetResponse(new Request("https://post.pistonmaster.net/posts/new")),
    ).toBeNull()
  })

  effectTest("omits the body for HEAD requests", () =>
    Effect.gen(function* () {
      const response = missingStaticAssetResponse(
        new Request("https://post.pistonmaster.net/assets/missing.css", { method: "HEAD" }),
      )

      expect(response?.status).toBe(404)
      expect(response?.headers.get("Cache-Control")).toBe("no-store")
      const body = response === null ? null : yield* readTestBody(() => response.text())
      expect(body).toBe("")
    }),
  )
})
