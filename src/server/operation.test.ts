import { describe, expect } from "bun:test"

import { APIError } from "better-auth/api"
import { Effect, Exit } from "effect"

import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"

import { AuthApiError, authApiOperation, OperationError } from "./operation"

describe("Better Auth API calls", () => {
  effectTest("return the endpoint result", () =>
    Effect.gen(function* () {
      const session = yield* authApiOperation("viewer.session", () =>
        Promise.resolve({ user: { id: "user-1" } }),
      )
      expect(session).toStrictEqual({ user: { id: "user-1" } })
    }),
  )

  effectTest("keep the status and message of an APIError", () =>
    Effect.gen(function* () {
      const exit = yield* authApiOperation("viewer.session", () =>
        failedRequest(APIError.fromStatus("UNAUTHORIZED", { message: "Invalid session." })),
      ).pipe(Effect.exit)
      expect(exit).toStrictEqual(
        Exit.fail(
          AuthApiError.make({
            operation: "viewer.session",
            status: 401,
            message: "Invalid session.",
          }),
        ),
      )
    }),
  )

  effectTest("report any other failure as an operation error", () =>
    Effect.gen(function* () {
      const cause = new TypeError("D1 unavailable")
      const exit = yield* authApiOperation("viewer.session", () => failedRequest(cause)).pipe(
        Effect.exit,
      )
      expect(exit).toStrictEqual(
        Exit.fail(OperationError.make({ operation: "viewer.session", cause })),
      )
    }),
  )
})
