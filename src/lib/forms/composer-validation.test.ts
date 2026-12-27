import { expect, test } from "bun:test"

import { MAX_POST_MARKDOWN_LENGTH } from "@/domain/validation"

import { firstComposerProblem } from "./composer-validation"

const valid = {
  title: "Hello",
  type: "text" as const,
  textContent: "A short note",
  tags: ["update"],
}

test("composer reasons follow the order of the fields and ignore hidden text", () => {
  expect(firstComposerProblem({ ...valid, title: " ", textContent: "", tags: [] })).toBe(
    "title_missing",
  )
  expect(firstComposerProblem({ ...valid, title: "a".repeat(101) })).toBe("title_too_long")
  expect(firstComposerProblem({ ...valid, textContent: " ", tags: [] })).toBe("text_missing")
  expect(
    firstComposerProblem({ ...valid, textContent: "a".repeat(MAX_POST_MARKDOWN_LENGTH + 1) }),
  ).toBe("text_too_long")
  expect(firstComposerProblem({ ...valid, tags: [] })).toBe("tags_missing")
  expect(firstComposerProblem({ ...valid, tags: ["a", "b", "c", "d", "e", "f"] })).toBe(
    "tags_too_many",
  )
  expect(firstComposerProblem({ ...valid, tags: ["..."] })).toBe("tag_invalid")
  expect(firstComposerProblem(valid)).toBeUndefined()
  for (const type of ["images", "video"] as const) {
    expect(firstComposerProblem({ ...valid, type, textContent: "" })).toBeUndefined()
  }
})
