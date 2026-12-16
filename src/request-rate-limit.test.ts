import { describe, expect, test } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"

import { requestAllowed, requestCredential, routeClass } from "./request-rate-limit"

const origin = "https://post.pistonmaster.net"

const allowRequest = requestAllowed
const secret = "test-only-auth-secret-at-least-32-characters"

/** Signs a session token the way Better Auth signs its session cookie. */
const signedToken = Effect.fn("signedToken")(function* (
  token: string,
  signingSecret: string = secret,
) {
  const key = yield* Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(signingSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  )
  const signature = yield* Effect.promise(() =>
    crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token)),
  )
  return encodeURIComponent(`${token}.${btoa(String.fromCodePoint(...new Uint8Array(signature)))}`)
})

function limiter(allowed = true) {
  const keys: string[] = []
  const binding: RateLimit = {
    limit: ({ key }) => {
      keys.push(key)
      return Promise.resolve({ success: allowed })
    },
  }
  return { binding, keys }
}

function failingLimiter(): RateLimit {
  return {
    limit: () => failedRequest(new Error("binding unavailable")),
  }
}

function limiters() {
  const anon = limiter()
  const auth = limiter()
  const user = limiter()
  return {
    anon,
    auth,
    user,
    env: {
      ANON_RATE_LIMITER: anon.binding,
      AUTH_RATE_LIMITER: auth.binding,
      USER_RATE_LIMITER: user.binding,
      BETTER_AUTH_SECRET: secret,
    },
  }
}

function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set("cf-connecting-ip", "203.0.113.7")
  return new Request(`${origin}${path}`, { ...init, headers })
}

function requestFrom(address: string, path: string) {
  return new Request(`${origin}${path}`, {
    method: path.startsWith("/api/auth") ? "POST" : "GET",
    headers: { "cf-connecting-ip": address },
  })
}

function credential(headers: HeadersInit) {
  return requestCredential(request("/", { headers }), secret)
}

describe("request rate limits", () => {
  effectTest("gives anonymous visitors one budget per address and route class", () =>
    Effect.gen(function* () {
      const { anon, env } = limiters()

      yield* allowRequest(request("/post/first"), env)
      yield* allowRequest(request("/post/second"), env)
      yield* allowRequest(request("/tag/memes"), env)

      expect(anon.keys).toEqual(["203.0.113.7:post", "203.0.113.7:post", "203.0.113.7:other"])
    }),
  )

  effectTest("shares one anonymous and auth budget across an IPv6 /64", () =>
    Effect.gen(function* () {
      const { anon, auth, env } = limiters()
      yield* allowRequest(requestFrom("2001:db8:1:2::1", "/"), env)
      yield* allowRequest(requestFrom("2001:0db8:0001:0002:ffff:aaaa:bbbb:cccc", "/"), env)
      yield* allowRequest(requestFrom("2001:db8:1:3::1", "/"), env)
      yield* allowRequest(requestFrom("2001:db8:1:2::9", "/api/auth/sign-in/email"), env)

      expect(anon.keys.slice(0, 3)).toEqual([
        "2001:db8:1:2::/64:feed",
        "2001:db8:1:2::/64:feed",
        "2001:db8:1:3::/64:feed",
      ])
      expect(auth.keys).toEqual(["auth:2001:db8:1:2::/64"])
    }),
  )

  effectTest("treats unrelated cookies as anonymous", () =>
    Effect.gen(function* () {
      const { anon, user, env } = limiters()

      yield* allowRequest(
        request("/", { headers: { cookie: "pistonpost_cookie_consent=x; sidebar_state=true" } }),
        env,
      )

      expect(anon.keys).toEqual(["203.0.113.7:feed"])
      expect(user.keys).toEqual([])
    }),
  )

  effectTest("limits signed-in traffic per session without exposing the token", () =>
    Effect.gen(function* () {
      const { anon, user, env } = limiters()
      const value = yield* signedToken("session-token")
      const secure = request("/", {
        headers: { cookie: `sidebar_state=true; __Secure-pistonpost.session_token=${value}` },
      })
      const local = request("/", { headers: { cookie: `pistonpost.session_token=${value}` } })
      const bearer = request("/", {
        headers: { authorization: `Bearer ${decodeURIComponent(value)}` },
      })
      const encodedBearer = request("/", { headers: { authorization: `bearer ${value}` } })

      yield* allowRequest(secure, env)
      yield* allowRequest(local, env)
      yield* allowRequest(bearer, env)
      yield* allowRequest(encodedBearer, env)

      expect(anon.keys).toEqual([])
      expect(user.keys).toHaveLength(4)
      expect(user.keys[0]).toStartWith("request:feed:")
      expect(new Set(user.keys).size).toBe(1)
      expect(user.keys.join(",")).not.toContain("session-token")
    }),
  )

  effectTest("keeps forged session cookies on the address budget", () =>
    Effect.gen(function* () {
      const { anon, user, env } = limiters()
      const otherSecret = yield* signedToken(
        "session-token",
        "another-secret-at-least-32-characters",
      )
      const ownToken = yield* signedToken("session-token")
      const forgedCookies = [
        "pistonpost.session_token=random-value",
        "pistonpost.session_token=token.not-a-signature",
        `__Secure-pistonpost.session_token=${otherSecret}`,
        `pistonpost.session_token=other${ownToken}`,
      ]

      for (const cookie of forgedCookies) {
        yield* allowRequest(request("/", { headers: { cookie } }), env)
      }

      expect(anon.keys).toEqual(forgedCookies.map(() => "203.0.113.7:feed"))
      expect(user.keys).toEqual([])
    }),
  )

  effectTest("keeps forged and unsigned bearer tokens on the address budget", () =>
    Effect.gen(function* () {
      const { anon, user, env } = limiters()
      const otherSecret = yield* signedToken(
        "session-token",
        "another-secret-at-least-32-characters",
      )
      const forged = [
        "Bearer random-value",
        "Bearer token.c2lnbmF0dXJlLXRoYXQtaXMtZm9ydHktZm91ci1jaGFycy0=",
        `Bearer ${otherSecret}`,
        "Basic dXNlcjpwYXNz",
      ]

      for (const authorization of forged) {
        yield* allowRequest(request("/_serverFn/abc", { headers: { authorization } }), env)
      }

      expect(anon.keys).toEqual(forged.map(() => "203.0.113.7:server-function"))
      expect(user.keys).toEqual([])
    }),
  )

  effectTest("treats credentials as anonymous when the auth secret is unavailable", () =>
    Effect.gen(function* () {
      const { anon, user, env } = limiters()
      const token = yield* signedToken("session-token")
      const cookie = `pistonpost.session_token=${token}`
      const failingSecret: SecretsStoreSecret = {
        get: () => failedRequest(new Error("secret unavailable")),
      }

      yield* allowRequest(request("/", { headers: { cookie } }), {
        ...env,
        BETTER_AUTH_SECRET: failingSecret,
      })

      expect(anon.keys).toEqual(["203.0.113.7:feed"])
      expect(user.keys).toEqual([])
    }),
  )

  effectTest("keeps public media on the address budget for signed-in visitors", () =>
    Effect.gen(function* () {
      const { anon, user, env } = limiters()

      yield* allowRequest(
        request("/media/image/asset/feed", { headers: { cookie: "pistonpost.session_token=t" } }),
        env,
      )

      expect(anon.keys).toEqual(["203.0.113.7:media"])
      expect(user.keys).toEqual([])
    }),
  )

  effectTest("rejects the request when its budget is spent", () =>
    Effect.gen(function* () {
      const { env } = limiters()
      const token = yield* signedToken("session-token")

      const anonymousAllowed = yield* allowRequest(request("/"), {
        ...env,
        ANON_RATE_LIMITER: limiter(false).binding,
      })
      expect(anonymousAllowed).toBe(false)
      const userAllowed = yield* allowRequest(
        request("/", { headers: { authorization: `Bearer ${token}` } }),
        {
          ...env,
          USER_RATE_LIMITER: limiter(false).binding,
        },
      )
      expect(userAllowed).toBe(false)
    }),
  )

  effectTest("applies the strict auth budget to auth actions but not session reads", () =>
    Effect.gen(function* () {
      const { auth, env } = limiters()

      const sessionReadAllowed = yield* allowRequest(request("/api/auth/get-session"), env)
      expect(sessionReadAllowed).toBe(true)
      expect(auth.keys).toEqual([])

      yield* allowRequest(request("/api/auth/sign-in/email", { method: "POST", body: "{}" }), env)
      expect(auth.keys).toEqual(["auth:203.0.113.7"])

      const blocked = { ...env, AUTH_RATE_LIMITER: limiter(false).binding }
      const blockedAllowed = yield* allowRequest(
        request("/api/auth/sign-in/email", { method: "POST", body: "{}" }),
        blocked,
      )
      expect(blockedAllowed).toBe(false)
    }),
  )

  effectTest("allows requests when a limiter binding fails", () =>
    Effect.gen(function* () {
      const env = {
        ANON_RATE_LIMITER: failingLimiter(),
        AUTH_RATE_LIMITER: failingLimiter(),
        USER_RATE_LIMITER: failingLimiter(),
        BETTER_AUTH_SECRET: secret,
      }

      const signOutAllowed = yield* allowRequest(
        request("/api/auth/sign-out", { method: "POST" }),
        env,
      )
      expect(signOutAllowed).toBe(true)
      const sessionAllowed = yield* allowRequest(
        request("/", { headers: { cookie: "pistonpost.session_token=t" } }),
        env,
      )
      expect(sessionAllowed).toBe(true)
    }),
  )

  effectTest("reads credentials only from a signed session cookie or bearer token", () =>
    Effect.gen(function* () {
      const value = yield* signedToken("session-token")

      const none = yield* credential({})
      expect(none).toBeNull()
      const emptyCookie = yield* credential({ cookie: "pistonpost.session_token=" })
      expect(emptyCookie).toBeNull()
      const dataCookie = yield* credential({ cookie: `pistonpost.session_data=${value}` })
      expect(dataCookie).toBeNull()
      const tokenCookie = yield* credential({ cookie: `pistonpost.session_token=${value}` })
      expect(tokenCookie).toBe("session:session-token")
      const bearer = yield* credential({ authorization: `Bearer ${value}` })
      expect(bearer).toBe("session:session-token")
    }),
  )

  test("classifies routes for keys and analytics without raw paths", () => {
    expect(routeClass("/post/private-id")).toBe("post")
    expect(routeClass("/user/alex")).toBe("other")
    expect(routeClass("/_serverFn/abc")).toBe("server-function")
  })
})
