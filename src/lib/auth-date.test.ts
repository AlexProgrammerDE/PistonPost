import { expect, test } from "bun:test"

import { utcDate } from "@/tests/test-time"

import { authTimestamp, formatAuthDate } from "./auth-date"

test("auth dates keep the same instant across JSON and Date inputs", () => {
  const text = "2026-03-29T01:00:00.001Z"
  const date = utcDate(text)
  expect(authTimestamp(text)).toBe(date.getTime())
  expect(formatAuthDate(text, { dateStyle: "medium" })).toBe(
    date.toLocaleDateString(undefined, { dateStyle: "medium" }),
  )
})

test("invalid invitation dates cannot remain pending or render as real dates", () => {
  expect(authTimestamp("bad date")).toBeLessThan(0)
  expect(formatAuthDate("bad date", { dateStyle: "short" })).toBe("–")
})
