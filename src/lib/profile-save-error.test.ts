import { describe, expect, test } from "bun:test"

import { ServerFunctionClientError } from "@/lib/server-function-error"

import { profileSaveErrorMessage, profileSaveErrors } from "./profile-save-error"

describe("profile save errors", () => {
  test("shows the server reason for a taken username", () => {
    const error = ServerFunctionClientError.fromDetails({
      code: "CONFLICT",
      message: "That username is already in use.",
    })

    expect(profileSaveErrorMessage(error)).toBe("That username is already in use.")
  })

  test("hides internal and unknown failures behind a generic message", () => {
    const internal = ServerFunctionClientError.fromDetails({
      code: "INTERNAL_ERROR",
      message: "Something went wrong. Try again.",
      requestId: "8f14e45f-ceea-467f-a0e6-8c5b0b1c7e4d",
    })
    const generic = "Your profile could not be saved. Check the fields and try again."

    expect(profileSaveErrorMessage(internal)).toBe(generic)
    expect(profileSaveErrorMessage(new Error("network down"))).toBe(generic)
  })
})

describe("profile save field errors", () => {
  const fieldNames = ["name", "username", "website"]

  test("puts each validation issue on its field", () => {
    const error = ServerFunctionClientError.fromDetails({
      code: "INVALID_INPUT",
      message: "Check the submitted values.",
      issues: [
        { path: "username", message: "Use letters, numbers, hyphen, dot, underscore, or tilde" },
        { path: "username", message: "Expected a value with a length of at most 32" },
        { path: "website", message: "Use an http or https link" },
      ],
    })

    expect(profileSaveErrors(error, fieldNames)).toEqual({
      form: null,
      fields: {
        username: "Use letters, numbers, hyphen, dot, underscore, or tilde",
        website: "Use an http or https link",
      },
    })
  })

  test("keeps the form message for issues outside the form", () => {
    const error = ServerFunctionClientError.fromDetails({
      code: "INVALID_INPUT",
      message: "Check the submitted values.",
      issues: [
        { path: "name", message: "Expected a value with a length of at least 1" },
        { path: "", message: "Expected an object" },
      ],
    })

    expect(profileSaveErrors(error, fieldNames)).toEqual({
      form: "Check the submitted values.",
      fields: { name: "Expected a value with a length of at least 1" },
    })
  })

  test("puts a taken username on the username field", () => {
    const error = ServerFunctionClientError.fromDetails({
      code: "CONFLICT",
      message: "That username is already in use.",
      issues: [{ path: "username", message: "That username is already in use." }],
    })

    expect(profileSaveErrors(error, fieldNames)).toEqual({
      form: null,
      fields: { username: "That username is already in use." },
    })
  })

  test("shows other failures on the form", () => {
    const error = ServerFunctionClientError.fromDetails({
      code: "CONFLICT",
      message: "That username is already in use.",
    })

    expect(profileSaveErrors(error, fieldNames)).toEqual({
      form: "That username is already in use.",
      fields: {},
    })
  })
})
