import assert from "node:assert/strict"
// oxlint-disable-next-line effecttsgo/node-builtin-import -- web-push sends only through a Node https.Agent, which this test points at the local server.
import { Agent } from "node:https"
import { connect } from "node:net"

import { Cause, Effect, Exit, Schema } from "effect"
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push"

import { effectTest } from "@/tests/effect-test"
import { runTestPromise } from "@/tests/run-test-effect"

import { readTestBody } from "../tests/read-test-body"
import { classifyPushFailure } from "./transport"

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
const decodeClaims = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ aud: Schema.String, sub: Schema.String })),
)

effectTest("delivers encrypted VAPID requests and classifies real expired-provider responses", () =>
  Effect.gen(function* () {
    let status = 201
    const captured: { headers: Headers; body: Buffer }[] = []
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: (request) =>
            runTestPromise(
              Effect.gen(function* () {
                const body = yield* readTestBody(() => request.arrayBuffer())
                captured.push({ headers: request.headers, body: Buffer.from(body) })
                return new Response("mock push response", { status })
              }),
            ),
        }),
      ),
      (running) => Effect.promise(() => running.stop(true)),
    )
    const agent = yield* Effect.acquireRelease(
      Effect.sync(() => new Agent()),
      (running) =>
        Effect.sync(() => {
          running.destroy()
        }),
    )
    // This test agent routes the synthetic provider request to the local mock transport.
    const { port } = server
    assert.ok(port !== undefined)
    agent.createConnection = () => connect({ host: "127.0.0.1", port })
    const browserKey = yield* Effect.promise(() =>
      crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
    )
    const browserPublicKey = yield* Effect.promise(() =>
      crypto.subtle.exportKey("raw", browserKey.publicKey),
    )
    const vapid = generateVAPIDKeys()
    const target = {
      endpoint: "https://push.invalid/dependency-validation",
      keys: {
        p256dh: Buffer.from(browserPublicKey).toString("base64url"),
        // Any 16 bytes work as the subscription's authentication secret.
        auth: Buffer.alloc(16, 7).toString("base64url"),
      },
    }
    const payload = yield* encodeJson({ title: "Validation", body: "encrypted test payload" })
    const options = {
      agent,
      TTL: 24 * 60 * 60,
      timeout: 5000,
      vapidDetails: {
        subject: "mailto:validation@example.invalid",
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      },
    }
    // A rejected delivery is a defect here. The loop below reads the provider error from it.
    const send = Effect.promise(() => sendNotification(target, payload, options))

    const delivered = yield* send
    assert.equal(delivered.statusCode, 201)
    for (const statusCode of [404, 410]) {
      status = statusCode
      const exit = yield* Effect.exit(send)
      assert.ok(Exit.isFailure(exit))
      const cause = Cause.squash(exit.cause)
      assert.ok(cause instanceof WebPushError)
      const failure = classifyPushFailure(cause, 0)
      assert.equal(failure._tag, "PushSubscriptionExpired")
      assert.ok("statusCode" in failure)
      assert.equal(failure.statusCode, statusCode)
    }
    assert.equal(captured.length, 3)
    for (const request of captured) {
      assert.equal(request.headers.get("content-encoding"), "aes128gcm")
      assert.equal(request.headers.get("ttl"), "86400")
      assert.ok(request.body.length > 0)
      assert.equal(request.body.includes(payload), false)
      const authorization = request.headers.get("authorization")
      const token = authorization?.match(/t=([^, ]+)/u)?.[1]
      assert.ok(token)
      const claimsPayload = token.split(".")[1]
      assert.ok(claimsPayload)
      assert.ok(authorization.includes(`k=${vapid.publicKey}`))
      const claims = yield* decodeClaims(Buffer.from(claimsPayload, "base64url").toString())
      assert.equal(claims.aud, "https://push.invalid")
      assert.equal(claims.sub, options.vapidDetails.subject)
    }
  }),
)
