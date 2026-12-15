import { describe, expect, test } from "bun:test"

import { Effect, Schema, Result } from "effect"

import { InvalidCursorError, NotFoundError, RepositoryError } from "@/domain/errors"
import { jsonText } from "@/lib/json-text"
import { effectTest } from "@/tests/effect-test"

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

async function rejectedValue(promise: Promise<unknown>) {
  return promise.then(() => null).catch((error: unknown) => error)
}

describe("server function failure mapping", () => {
  test("maps expected Effect failures to the public wire contract", async () => {
    const cursorFailure = await InvalidCursorError.make({ reason: "bad encoding" }).pipe(
      Effect.fail,
      runServerEffect,
      rejectedValue,
    )
    const missingFailure = await NotFoundError.make({ entity: "post", id: "post-1" }).pipe(
      Effect.fail,
      runServerEffect,
      rejectedValue,
    )

    expect(cursorFailure).toMatchObject({
      _tag: "ServerFunctionFailure",
      error: { code: "INVALID_INPUT" },
    })
    expect(missingFailure).toMatchObject({
      _tag: "ServerFunctionFailure",
      error: { code: "NOT_FOUND" },
    })
  })

  test("keeps repository failures private", async () => {
    const cause = RepositoryError.make({ operation: "read secret row", message: "SQL text" })
    const failure = await cause.pipe(Effect.fail, runServerEffect, rejectedValue)

    expect(failure).toMatchObject({
      error: {
        code: "INTERNAL_ERROR",
        message: "Something went wrong. Try again.",
      },
    })
  })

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

test("preserves composed application failures and hides operational causes", async () => {
  const expected = conflictFailure("The draft changed in another session.")
  expect(await expected.pipe(Effect.fail, runServerEffect, rejectedValue)).toBe(expected)
  const privateFailure = await rejectedValue(
    bindingOperation("save-draft", () => Promise.reject(new Error("private database detail"))).pipe(
      runServerEffect,
    ),
  )
  expect(privateFailure).toMatchObject({
    error: { code: "INTERNAL_ERROR", message: "Something went wrong. Try again." },
  })
  if (!isServerFunctionFailure(privateFailure)) {
    throw new TypeError("Expected a ServerFunctionFailure.")
  }
  expect(jsonText(privateFailure.error)).not.toContain("private database detail")
})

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
  test("passes framework control flow through unchanged", async () => {
    const redirect = new Error("redirect")
    const reported: unknown[] = []
    const result = await rejectedValue(
      runPublicServerFunctionChain(
        () => Promise.reject(redirect),
        (error) =>
          Effect.sync(() => {
            reported.push(error)
          }),
        (cause) => cause === redirect,
      ),
    )
    expect(result).toBe(redirect)
    expect(reported).toEqual([])
  })

  test("reports and rejects with the public wire error", async () => {
    const reported: unknown[] = []
    const result = await rejectedValue(
      runPublicServerFunctionChain(
        () => Promise.reject(conflictFailure("The draft changed in another session.")),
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
  })

  test("resolves with the chain result", async () => {
    expect(
      await runPublicServerFunctionChain(
        () => Promise.resolve("done"),
        () => Effect.void,
        () => false,
      ),
    ).toBe("done")
  })
})
