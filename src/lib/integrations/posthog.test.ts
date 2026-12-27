import { describe, expect, test } from "bun:test"

import type { CaptureResult } from "posthog-js/dist/module.slim"

import { userLinkClickedProperties } from "./analytics-events"
import {
  classifyAnalyticsPath,
  sanitizeAnalyticsUrl,
  sanitizePostHogCapture,
} from "./posthog-client"

const location = { origin: "https://post.pistonmaster.net", pathname: "/post/post-secret" }

function captureOf(event: string, properties: CaptureResult["properties"]): CaptureResult {
  return { uuid: "00000000-0000-4000-8000-000000000001", event, properties }
}

const capture: CaptureResult = {
  uuid: "00000000-0000-4000-8000-000000000000",
  event: "$pageview",
  properties: {
    token: "public-project-token",
    distinct_id: "anonymous-id",
    $current_url: "https://post.pistonmaster.net/user/alex?token=secret",
    $pathname: "/user/alex",
    $title: "Alex's profile",
    $referrer: "https://post.pistonmaster.net/post/private-id",
    $elements: [{ text: "private post title" }],
    username: "alex",
  },
  $set: { email: "alex@example.com" },
}

describe("PostHog privacy boundary", () => {
  test("classifies dynamic pages without retaining their identifiers", () => {
    expect(classifyAnalyticsPath("/post/post-secret")).toBe("post")
    expect(classifyAnalyticsPath("/post/post-secret/edit")).toBe("post-edit")
    expect(classifyAnalyticsPath("/tag/private-tag")).toBe("tag")
    expect(classifyAnalyticsPath("/user/alex")).toBe("profile")
    expect(classifyAnalyticsPath("/settings/security")).toBe("account-settings")
  })

  test("removes content, identity, and dynamic URL properties", () => {
    const result = sanitizePostHogCapture(capture, {
      origin: "https://post.pistonmaster.net",
      pathname: "/user/alex",
    })

    expect(result).toEqual({
      uuid: capture.uuid,
      event: "$pageview",
      properties: {
        token: "public-project-token",
        distinct_id: "anonymous-id",
        $current_url: "https://post.pistonmaster.net/__route/profile",
        $pathname: "/__route/profile",
        route: "profile",
        $geoip_disable: true,
      },
    })
  })

  test("reduces link and resource URLs to route classes, assets, or origins", () => {
    expect(sanitizeAnalyticsUrl("/user/alex?tab=posts", location)).toBe(
      "https://post.pistonmaster.net/__route/profile",
    )
    expect(sanitizeAnalyticsUrl("https://post.pistonmaster.net/assets/app-1a2b.js", location)).toBe(
      "https://post.pistonmaster.net/assets/app-1a2b.js",
    )
    expect(sanitizeAnalyticsUrl("https://www.example.com/private/page?q=1", location)).toBe(
      "https://www.example.com",
    )
    expect(sanitizeAnalyticsUrl("mailto:someone@example.com", location)).toBe("")
  })

  test("keeps autocapture element chains without link targets", () => {
    const result = sanitizePostHogCapture(
      captureOf("$autocapture", {
        $event_type: "click",
        $elements_chain:
          'a.font-medium:attr__href="/external?url=https%3A%2F%2Fexample.com%2Fsecret"href="/user/alex"nth-child="1"nth-of-type="1";div:nth-child="2"nth-of-type="1"',
        $external_click_url: "https://example.com/secret",
      }),
      location,
    )

    expect(result?.properties["$event_type"]).toBe("click")
    expect(result?.properties["$elements_chain"]).toBe(
      'a.font-medium:attr__href="https://post.pistonmaster.net/__route/external"href="https://post.pistonmaster.net/__route/profile"nth-child="1"nth-of-type="1";div:nth-child="2"nth-of-type="1"',
    )
    expect(result?.properties).not.toHaveProperty("$external_click_url")
  })

  test("keeps exception details with page URLs reduced to route classes", () => {
    const result = sanitizePostHogCapture(
      captureOf("$exception", {
        $exception_list: [
          {
            type: "TypeError",
            value: "Failed to load https://post.pistonmaster.net/post/post-secret?draft=1",
            stacktrace: {
              frames: [{ filename: "https://post.pistonmaster.net/assets/app-1a2b.js", lineno: 3 }],
            },
          },
        ],
        $exception_level: "error",
        $exception_steps: [{ message: "opened /post/post-secret" }],
      }),
      location,
    )

    expect(result?.properties["$exception_list"]).toEqual([
      {
        type: "TypeError",
        value: "Failed to load https://post.pistonmaster.net/__route/post",
        stacktrace: {
          frames: [{ filename: "https://post.pistonmaster.net/assets/app-1a2b.js", lineno: 3 }],
        },
      },
    ])
    expect(result?.properties["$exception_level"]).toBe("error")
    expect(result?.properties).not.toHaveProperty("$exception_steps")
  })

  test("keeps failure stages without capturing composer content or credentials", () => {
    const failure = sanitizePostHogCapture(
      captureOf("post_submission_failed", {
        stage: "validation",
        reason: "tags_missing",
        draft: "unpublished",
        token: "project",
        distinct_id: "visitor",
        $session_id: "session",
      }),
      location,
    )
    expect(failure?.properties).toMatchObject({
      stage: "validation",
      reason: "tags_missing",
      token: "project",
      distinct_id: "visitor",
      $session_id: "session",
    })
    expect(failure?.properties).not.toHaveProperty("draft")
    for (const reason of ["my unpublished draft", "someone@example.test", { code: "draft" }]) {
      expect(
        sanitizePostHogCapture(
          captureOf("post_submission_failed", { stage: "validation", reason }),
          location,
        ),
      ).toBeNull()
    }
    const auth = sanitizePostHogCapture(
      captureOf("auth_request_completed", {
        action: "sign_in",
        success: false,
        email: "private@example.test",
      }),
      location,
    )
    expect(auth?.properties["success"]).toBe(false)
    expect(auth?.properties).not.toHaveProperty("email")
  })

  test("keeps only declared properties on catalog events", () => {
    const result = sanitizePostHogCapture(
      captureOf("post_created", {
        post_type: "images",
        visibility: "public",
        media_count: 12,
        tag_count: 2,
        title: "private post title",
      }),
      location,
    )

    expect(result?.properties).toMatchObject({
      post_type: "images",
      visibility: "public",
      media_count: 12,
      tag_count: 2,
      route: "post",
    })
    expect(result?.properties).not.toHaveProperty("title")
  })

  test("describes an outbound user link by its host only", () => {
    expect(
      userLinkClickedProperties(
        new URL("https://www.example.com/path?secret=1"),
        "link_warning_dialog",
      ),
    ).toEqual({
      partner_id: null,
      link_domain: "example.com",
      category: "other",
      placement: "link_warning_dialog",
      position: null,
      in_stock: null,
      is_affiliate: false,
    })
  })
})
