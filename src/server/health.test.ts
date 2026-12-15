import { describe, expect, test } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { readTestBody } from "../tests/read-test-body"
import { healthResponse } from "./health"

describe("health check", () => {
  effectTest("reports ok to GET", () =>
    Effect.gen(function* () {
      const response = healthResponse("GET")

      expect(response.status).toBe(200)
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8")
      const body: unknown = yield* readTestBody(() => response.json())
      expect(body).toEqual({ status: "ok" })
    }),
  )

  effectTest("answers HEAD with the GET status and headers and no body", () =>
    Effect.gen(function* () {
      const response = healthResponse("HEAD")

      expect(response.status).toBe(200)
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8")
      expect(response.body).toBeNull()
      const body = yield* readTestBody(() => response.text())
      expect(body).toBe("")
    }),
  )

  test("rejects other methods with the allowed methods", () => {
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const response = healthResponse(method)

      expect(response.status).toBe(405)
      expect(response.headers.get("Allow")).toBe("GET, HEAD")
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      expect(response.body).toBeNull()
    }
  })
})
