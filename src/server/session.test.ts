import { describe, expect, test } from "bun:test"

import { utcDate } from "@/tests/test-time"

import { isActiveAdministrator } from "./request-session"

describe("administrator authorization", () => {
  test("uses fresh database role state instead of cached client state", () => {
    const now = utcDate("2026-11-16T00:00:00Z")
    expect(isActiveAdministrator({ role: "admin", banned: false }, now)).toBeTrue()
    expect(isActiveAdministrator({ role: "user", banned: false }, now)).toBeFalse()
    expect(isActiveAdministrator({ role: "admin", banned: true }, now)).toBeFalse()
    expect(isActiveAdministrator(undefined, now)).toBeFalse()
  })
})
