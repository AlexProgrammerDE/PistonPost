import { describe, expect } from "bun:test"
import assert from "node:assert/strict"

import { Effect, Schema, Result } from "effect"

import { InvalidCursorError, NotFoundError, RepositoryError } from "@/domain/errors"
import { effectTest } from "@/tests/effect-test"
import { jsonText } from "@/tests/json-text"
import { rejection } from "@/tests/rejection"
import { failedRequest } from "@/tests/run-test-effect"

import { bindingOperation, OperationError } from "./operation"
import {
  conflictFailure,
  normalizeServerFunctionFailure,
  publicServerFunctionError,
  runPublicServerFunctionChain,
  runServerEffect,
  ServerFunctionFailure,
} from "./server-function-failure"

const isServerFunctionFailure = Schema.is(ServerFunctionFailure)

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

describe("server function failure mapping", () => {
  effectTest("maps expected Effect failures to the public wire contract", () =>
    Effect.gen(function* () {
      const cursorFailure = yield* InvalidCursorError.make({ reason: "bad encoding" }).pipe(
        Effect.fail,
        runServerEffect,
        rejection,
      )
      const missingFailure = yield* NotFoundError.make({ entity: "post", id: "post-1" }).pipe(
        Effect.fail,
        runServerEffect,
        rejection,
      )

      expect(cursorFailure).toMatchObject({
        _tag: "ServerFunctionFailure",
        error: { code: "INVALID_INPUT" },
      })
      expect(missingFailure).toMatchObject({
        _tag: "ServerFunctionFailure",
        error: { code: "NOT_FOUND" },
      })
    }),
  )

  effectTest("keeps repository failures private", () =>
    Effect.gen(function* () {
      const cause = RepositoryError.make({ operation: "read secret row", message: "SQL text" })
      const failure = yield* cause.pipe(Effect.fail, runServerEffect, rejection)

      expect(failure).toMatchObject({
        error: {
          code: "INTERNAL_ERROR",
          message: "Something went wrong. Try again.",
        },
      })
    }),
  )

  effectTest("normalizes validation errors without exposing unrelated defects", () =>
    Effect.gen(function* () {
      const parsed = Schema.decodeResult(
        Schema.Struct({
          title: Schema.String.check(Schema.isMinLength(1, { message: "Add a title." })),
          text: Schema.String.check(Schema.isMinLength(1, { message: "Add some text." })),
        }),
        { errors: "all" },
      )({ title: "", text: "" })
      expect(Result.isSuccess(parsed)).toBeFalse()
      if (Result.isSuccess(parsed)) return

      const validation = yield* normalizeServerFunctionFailure(parsed.failure)
      const defect = yield* normalizeServerFunctionFailure(new Error("private database error"))

      expect(validation.error).toEqual({
        code: "INVALID_INPUT",
        message: "Check the submitted values.",
        issues: [
          { path: "title", message: "Add a title." },
          { path: "text", message: "Add some text." },
        ],
      })
      expect(defect).toBeInstanceOf(ServerFunctionFailure)
      expect(defect.error).toMatchObject({
        code: "INTERNAL_ERROR",
        message: "Something went wrong. Try again.",
      })
      expect(defect.error.message).not.toContain("database")
    }),
  )
})

effectTest("preserves composed application failures and hides operational causes", () =>
  Effect.gen(function* () {
    const expected = conflictFailure("The draft changed in another session.")
    const rejected = yield* expected.pipe(Effect.fail, runServerEffect, rejection)
    expect(rejected).toBe(expected)
    const privateFailure = yield* rejection(
      bindingOperation("save-draft", () =>
        failedRequest(new Error("private database detail")),
      ).pipe(runServerEffect),
    )
    expect(privateFailure).toMatchObject({
      error: { code: "INTERNAL_ERROR", message: "Something went wrong. Try again." },
    })
    assert.ok(isServerFunctionFailure(privateFailure), "Expected a ServerFunctionFailure.")
    expect(jsonText(privateFailure.error)).not.toContain("private database detail")
  }),
)

effectTest("the public middleware envelope strips causes before error serialization", () =>
  Effect.gen(function* () {
    const cause = OperationError.make({
      operation: "write",
      cause: { sql: "private SQL text", providerToken: "private-token" },
    })
    const publicError = yield* publicServerFunctionError(cause)
    expect(publicError).not.toBeInstanceOf(Error)
    expect(publicError).toEqual({
      code: "INTERNAL_ERROR",
      message: "Something went wrong. Try again.",
      requestId: expect.any(String),
    })
    expect(new Set(Reflect.ownKeys(publicError))).toEqual(new Set(["code", "message", "requestId"]))
    const publicJson = yield* encodeJson(publicError)
    expect(publicJson).not.toContain("private")
    const expected = conflictFailure("The draft changed in another session.")
    Object.assign(expected.error, { cause, debug: "private SQL text" })
    const conflict = yield* publicServerFunctionError(expected)
    expect(conflict).toEqual({
      code: "CONFLICT",
      message: "The draft changed in another session.",
    })
    expect(expected.error).toHaveProperty("cause", cause)
  }),
)

effectTest("a conflict with one input keeps that input in the public error", () =>
  Effect.gen(function* () {
    const issues = [{ path: "username", message: "That username is already in use." }]
    const publicError = yield* publicServerFunctionError(
      conflictFailure("That username is already in use.", issues),
    )
    expect(publicError).toEqual({
      code: "CONFLICT",
      message: "That username is already in use.",
      issues,
    })
  }),
)

effectTest("gives each internal failure its own request ID", () =>
  Effect.gen(function* () {
    const first = yield* publicServerFunctionError(new Error("first"))
    const second = yield* publicServerFunctionError(new Error("second"))
    expect(first.code).toBe("INTERNAL_ERROR")
    expect(second.code).toBe("INTERNAL_ERROR")
    if (first.code !== "INTERNAL_ERROR" || second.code !== "INTERNAL_ERROR") return
    expect(first.requestId).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u,
    )
    expect(first.requestId).not.toBe(second.requestId)
  }),
)

describe("public server function chain", () => {
  effectTest("passes framework control flow through unchanged", () =>
    Effect.gen(function* () {
      const redirect = new Error("redirect")
      const reported: unknown[] = []
      const result = yield* rejection(
        runPublicServerFunctionChain(
          () => failedRequest(redirect),
          (error) =>
            Effect.sync(() => {
              reported.push(error)
            }),
          (cause) => cause === redirect,
        ),
      )
      expect(result).toBe(redirect)
      expect(reported).toEqual([])
    }),
  )

  effectTest("reports and rejects with the public wire error", () =>
    Effect.gen(function* () {
      const reported: unknown[] = []
      const result = yield* rejection(
        runPublicServerFunctionChain(
          () => failedRequest(conflictFailure("The draft changed in another session.")),
          (error) =>
            Effect.sync(() => {
              reported.push(error)
            }),
          () => false,
        ),
      )
      expect(result).toEqual({ code: "CONFLICT", message: "The draft changed in another session." })
      expect(reported).toEqual([result])
      expect(result).not.toBeInstanceOf(Error)
    }),
  )

  effectTest("resolves with the chain result", () =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() =>
        runPublicServerFunctionChain(
          () => Promise.resolve("done"),
          () => Effect.void,
          () => false,
        ),
      )
      expect(result).toBe("done")
    }),
  )
})
