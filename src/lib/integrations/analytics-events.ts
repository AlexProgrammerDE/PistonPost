import { pipe } from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

import { contentReportReasons } from "@/lib/content-report"

const submissionFailureReason = Schema.Literals([
  "title_missing",
  "title_too_long",
  "text_missing",
  "text_too_long",
  "tags_missing",
  "tags_too_many",
  "tag_invalid",
  "media_missing",
  "media_pending",
  "verification",
  "upload",
  "draft",
  "publish",
  "other",
])
export type SubmissionFailureReason = typeof submissionFailureReason.Type

/**
 * Every custom PostHog event and its properties. Names are snake_case `object_action` in the past
 * tense. Properties describe the action only: never post text, titles, tags, usernames, IDs, or
 * full URLs. The PostHog sanitizer always keeps the properties declared here for each event.
 */
export const analyticsEvents = {
  composer_opened: Schema.Struct({}),
  composer_started: Schema.Struct({}),
  post_submission_attempted: Schema.Struct({}),
  post_submission_failed: Schema.Struct({
    stage: Schema.Literals(["validation", "publish"]),
    reason: submissionFailureReason,
  }),
  auth_request_completed: Schema.Struct({
    action: Schema.Literals(["sign_in", "sign_up"]),
    success: Schema.Boolean,
  }),
  signup_completed: Schema.Struct({ method: Schema.Literal("email") }),
  post_created: Schema.Struct({
    post_type: Schema.Literals(["text", "images", "video"]),
    visibility: Schema.Literals(["public", "unlisted"]),
    media_count: Schema.Int,
    tag_count: Schema.Int,
  }),
  comment_created: Schema.Struct({ is_reply: Schema.Boolean }),
  post_hearted: Schema.Struct({ placement: Schema.Literals(["feed", "post"]) }),
  follow_created: Schema.Struct({ target_type: Schema.Literals(["user", "tag"]) }),
  follow_removed: Schema.Struct({ target_type: Schema.Literals(["user", "tag"]) }),
  report_submitted: Schema.Struct({
    target_type: Schema.Literals(["post", "comment", "profile"]),
    reason: Schema.Literals(contentReportReasons.map((reason) => reason.value)),
  }),
  outbound_link_clicked: Schema.Struct({
    partner_id: Schema.NullOr(Schema.String),
    link_domain: Schema.String,
    category: Schema.Literals(["proxy", "account", "sponsor", "social", "docs", "other"]),
    placement: Schema.Literals(["link_warning_dialog", "link_warning_page"]),
    position: Schema.NullOr(Schema.Int),
    in_stock: Schema.NullOr(Schema.Boolean),
    is_affiliate: Schema.Boolean,
  }),
} as const

export type AnalyticsEventName = keyof typeof analyticsEvents
export type AnalyticsEventProperties<Name extends AnalyticsEventName> =
  (typeof analyticsEvents)[Name]["Type"]

const propertyNamesByEvent: Record.ReadonlyRecord<string, ReadonlySet<string>> = pipe(
  analyticsEvents,
  Record.map(
    (schema: { readonly fields: Record.ReadonlyRecord<string, unknown> }): ReadonlySet<string> =>
      new Set(Record.keys(schema.fields)),
  ),
)

/** The property names declared for a catalog event, or `undefined` for any other event. */
export function analyticsEventPropertyNames(event: string): ReadonlySet<string> | undefined {
  return Option.getOrUndefined(Record.get(propertyNamesByEvent, event))
}

/** Outbound user links carry only the destination host. Partner links do not exist yet. */
export function userLinkClickedProperties(
  url: URL,
  placement: AnalyticsEventProperties<"outbound_link_clicked">["placement"],
): AnalyticsEventProperties<"outbound_link_clicked"> {
  return {
    partner_id: null,
    link_domain: url.hostname.replace(/^www\./u, ""),
    category: "other",
    placement,
    position: null,
    in_stock: null,
    is_affiliate: false,
  }
}
