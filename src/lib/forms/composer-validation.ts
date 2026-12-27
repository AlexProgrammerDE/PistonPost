import { Schema, Option } from "effect"

import { MAX_POST_MARKDOWN_LENGTH, MAX_TAGS_PER_POST, tagSchema } from "@/domain/validation"
import type { SubmissionFailureReason } from "@/lib/integrations/analytics-events"
import type { ComposerValues } from "@/lib/post-composer-atoms"

export const titleSchema = Schema.Trim.check(
  Schema.isMinLength(1, { message: "Add a title." }),
).check(Schema.isMaxLength(100, { message: "Use 100 characters or fewer." }))
export const textSchema = Schema.Trim.check(
  Schema.isMinLength(1, { message: "Write something before posting." }),
).check(
  Schema.isMaxLength(MAX_POST_MARKDOWN_LENGTH, { message: "Use 10,000 characters or fewer." }),
)
export const tagsSchema = tagSchema
  .pipe(Schema.Array, Schema.mutable)
  .check(Schema.isMinLength(1, { message: "Add at least one tag." }))
  .check(Schema.isMaxLength(MAX_TAGS_PER_POST, { message: "Use at most five tags." }))

const acceptsTitle = Schema.decodeUnknownOption(titleSchema)
const acceptsText = Schema.decodeUnknownOption(textSchema)
const acceptsTags = Schema.decodeUnknownOption(tagsSchema)

/** Match the first invalid field in form order. No value or error message leaves this function. */
export function firstComposerProblem(
  values: Pick<ComposerValues, "title" | "type" | "textContent" | "tags">,
): SubmissionFailureReason | undefined {
  if (Option.isNone(acceptsTitle(values.title)))
    return values.title.trim() ? "title_too_long" : "title_missing"
  if (values.type === "text" && Option.isNone(acceptsText(values.textContent)))
    return values.textContent.trim() ? "text_too_long" : "text_missing"
  if (Option.isNone(acceptsTags(values.tags))) {
    if (values.tags.length === 0) return "tags_missing"
    return values.tags.length > MAX_TAGS_PER_POST ? "tags_too_many" : "tag_invalid"
  }
  return undefined
}
