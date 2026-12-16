import { describe, expect, test } from "bun:test"
import assert from "node:assert/strict"

import { Result } from "effect"

import { decodeVapidPublicKey, pushOwnership, pushSubscriptionUsesKey } from "./push-notifications"

const currentKey =
  "BOrUsnGGJlNcU2YRgSCjjnGpL4e8kN7-Lcq3H2T4yWnMtj6eBrc2yb7bU6QqeO6K0hoEJ5lRu2kcVjnKZ8f0Hmg"
const previousKey =
  "BFmQ1sUq7lDLWj2PAbJ8YwGJDp4Bj1lOYG1TjSdwEbbcS7ETpp9fUZVlj6WfcaVJpQKgnWzYQJ2ZG_jXbqI3aCk"

function subscriptionWith(key: string | null) {
  if (key === null) return { options: { applicationServerKey: null } }
  const decoded = decodeVapidPublicKey(key)
  assert.ok(Result.isSuccess(decoded))
  const bytes = decoded.success
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return { options: { applicationServerKey: buffer } }
}

describe("VAPID public key decoding", () => {
  test("decodes URL-safe base64 with omitted padding", () => {
    const decoded = decodeVapidPublicKey("AQIDBA")
    assert.ok(Result.isSuccess(decoded))
    expect(Array.from(decoded.success)).toEqual([1, 2, 3, 4])
  })
  test("rejects malformed keys", () => {
    expect(Result.isFailure(decodeVapidPublicKey("!"))).toBe(true)
  })
})

describe("push subscription checks", () => {
  test("detects a subscription made with a different server key", () => {
    const key = decodeVapidPublicKey(currentKey)
    assert.ok(Result.isSuccess(key))
    expect(pushSubscriptionUsesKey(subscriptionWith(currentKey), key.success)).toBe(true)
    expect(pushSubscriptionUsesKey(subscriptionWith(previousKey), key.success)).toBe(false)
    expect(pushSubscriptionUsesKey(subscriptionWith(null), key.success)).toBe(false)
  })

  test("keeps push with the account that turned it on", () => {
    expect(pushOwnership("first", "first")).toBe("owned")
    expect(pushOwnership("first", "second")).toBe("other-account")
    expect(pushOwnership(null, "second")).toBe("unclaimed")
  })
})
