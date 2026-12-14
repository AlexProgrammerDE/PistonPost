import { Effect } from "effect"
import { FetchHttpClient } from "effect/http"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
/// <reference lib="webworker" />

import { stageSharedContent } from "./local-store"
import { safeNotificationPayload } from "./notification"
import { MAX_SHARED_BYTES, sharedContentSchema, truncateSharedTitle } from "./share-intake"

declare const self: ServiceWorkerGlobalScope

const OFFLINE_CACHE = "pistonpost-offline-v3"
// Static assets drop the .html extension, so /offline.html redirects to /offline. Cache the page at
// its final URL, because a browser rejects a redirected response as the answer to a navigation.
const OFFLINE_PAGE = "/offline"
const OFFLINE_ASSETS = [OFFLINE_PAGE, "/offline.css", "/offline.js"]

/** A service worker step failed. */
class WorkerError extends Schema.TaggedError<WorkerError, { readonly brand: unique symbol }>()(
  "WorkerError",
  { message: Schema.String, cause: Schema.optional(Schema.Unknown) },
) {}

function attempt<A>(message: string, run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => WorkerError.make({ message, cause }) })
}

/**
 * The service worker entry point. Each event that waits on work runs one program here, so the
 * browser keeps the worker alive until it settles.
 */
function runWorkerEffect<A, E>(effect: Effect.Effect<A, E>) {
  // oxlint-disable-next-line eslint/no-restricted-properties -- service worker event entry point; ExtendableEvent.waitUntil needs a Promise.
  return Effect.runPromise(effect)
}

/** Fetches with the platform fetch, for requests that pass through the worker unchanged. */
function fetchResponse(input: RequestInfo, init?: RequestInit) {
  return Effect.gen(function* () {
    const fetch = yield* FetchHttpClient.Fetch
    return yield* attempt("The request failed.", () => fetch(input, init))
  })
}

/** Stores a fresh copy so the cached response never carries the redirected flag. */
const cacheOfflineAsset = Effect.fn("ServiceWorker.cacheOfflineAsset")(function* (
  cache: Cache,
  path: string,
) {
  const response = yield* fetchResponse(path, { cache: "no-cache" })
  if (!response.ok) {
    return yield* WorkerError.make({
      message: `Could not cache ${path}: ${response.status.toString()}`,
    })
  }
  const body = yield* attempt(`Could not cache ${path}`, () => response.blob())
  return yield* attempt(`Could not cache ${path}`, () =>
    cache.put(path, new Response(body, { status: 200, headers: response.headers })),
  )
})

const install = Effect.gen(function* () {
  const cache = yield* attempt("The offline cache could not open.", () =>
    caches.open(OFFLINE_CACHE),
  )
  yield* Effect.forEach(OFFLINE_ASSETS, (path) => cacheOfflineAsset(cache, path), {
    concurrency: "unbounded",
    discard: true,
  })
  // No application documents or versioned app assets are cached, so taking over is safe.
  yield* attempt("The worker could not take over.", () => self.skipWaiting())
})

const activate = Effect.gen(function* () {
  const keys = yield* attempt("The caches could not be listed.", () => caches.keys())
  const oldKeys = keys.filter(
    (key) => key.startsWith("pistonpost-offline-") && key !== OFFLINE_CACHE,
  )
  yield* Effect.forEach(
    oldKeys,
    (key) => attempt("An old cache could not be removed.", () => caches.delete(key)),
    { concurrency: "unbounded", discard: true },
  )
  // Start navigation requests while the worker boots instead of after it.
  if ("navigationPreload" in self.registration) {
    yield* attempt("Navigation preload could not start.", () =>
      self.registration.navigationPreload.enable(),
    ).pipe(Effect.ignore)
  }
  yield* attempt("The worker could not claim its pages.", () => self.clients.claim())
})

self.addEventListener("install", (event) => {
  event.waitUntil(runWorkerEffect(install))
})

self.addEventListener("activate", (event) => {
  event.waitUntil(runWorkerEffect(activate))
})

const unsupportedShare = () => WorkerError.make({ message: "Unsupported share" })

/** Reads the body in chunks and stops once it passes the limit, so it is never buffered unbounded. */
function readBoundedBody(body: ReadableStream<unknown>) {
  return Stream.fromReadableStream({ evaluate: () => body, onError: unsupportedShare }).pipe(
    Stream.runFoldEffect(
      () => ({ bytes: 0, chunks: [] as Uint8Array<ArrayBuffer>[] }),
      (read, chunk) => {
        if (!(chunk instanceof Uint8Array)) {
          return Effect.fail(
            WorkerError.make({ message: "The request stream returned a non-byte chunk." }),
          )
        }
        const bytes = read.bytes + chunk.byteLength
        // Content-Length is not reliable. Bound the streamed body before parsing multipart data.
        if (bytes > MAX_SHARED_BYTES + 128 * 1024) {
          return Effect.fail(WorkerError.make({ message: "Share too large" }))
        }
        read.chunks.push(new Uint8Array(chunk))
        return Effect.succeed({ bytes, chunks: read.chunks })
      },
    ),
    Effect.map(({ chunks }) => chunks),
  )
}

const receiveShare = Effect.fn("ServiceWorker.receiveShare")(function* (request: Request) {
  const body: ReadableStream<unknown> | null = request.body
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data") || !body) {
    return yield* unsupportedShare()
  }
  const chunks = yield* readBoundedBody(body)
  const form = yield* attempt("Unsupported share", () =>
    new Response(new Blob(chunks), { headers: request.headers }).formData(),
  )
  const title = form.get("title") ?? ""
  const content = yield* Schema.decodeUnknownEffect(sharedContentSchema)(
    {
      title: typeof title === "string" ? truncateSharedTitle(title) : title,
      text: form.get("text") ?? "",
      url: form.get("url") ?? "",
      files: form.getAll("files").filter((value) => value instanceof File && value.size > 0),
    },
    { errors: "all" },
  )
  const id = yield* stageSharedContent(content)
  return Response.redirect(new URL(`/posts/new?shareId=${id}`, self.location.origin), 303)
})

function sharedContentResponse(request: Request) {
  return receiveShare(request).pipe(
    Effect.orElseSucceed(() =>
      Response.redirect(new URL("/posts/new?shareError=unavailable", self.location.origin), 303),
    ),
  )
}

const offlineAssetResponse = Effect.fn("ServiceWorker.offlineAsset")(function* (
  request: Request,
  path: string,
) {
  const cache = yield* attempt("The offline cache could not open.", () =>
    caches.open(OFFLINE_CACHE),
  )
  const cached = yield* attempt("The offline cache could not be read.", () => cache.match(path))
  return cached ?? (yield* fetchResponse(request))
})

const navigationResponse = Effect.fn("ServiceWorker.navigation")(
  function* (event: FetchEvent) {
    const preloaded: unknown = yield* attempt(
      "Navigation preload failed.",
      () => event.preloadResponse,
    )
    return preloaded instanceof Response ? preloaded : yield* fetchResponse(event.request)
  },
  Effect.catchTag("WorkerError", () =>
    attempt("The offline page could not be read.", () =>
      caches.match(OFFLINE_PAGE, { cacheName: OFFLINE_CACHE }),
    ).pipe(
      Effect.map(
        (fallback) =>
          fallback ?? new Response("You are offline. Reconnect and try again.", { status: 503 }),
      ),
    ),
  ),
)

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname === "/share" && event.request.method === "POST") {
    event.respondWith(runWorkerEffect(sharedContentResponse(event.request)))
    return
  }
  if (event.request.method !== "GET") return
  if (OFFLINE_ASSETS.includes(url.pathname)) {
    event.respondWith(runWorkerEffect(offlineAssetResponse(event.request, url.pathname)))
  } else if (event.request.mode === "navigate") {
    event.respondWith(runWorkerEffect(navigationResponse(event)))
  }
})

const clearBadge = Effect.suspend(() =>
  "clearAppBadge" in self.navigator
    ? attempt("The badge could not be cleared.", () => self.navigator.clearAppBadge()).pipe(
        Effect.ignore,
      )
    : Effect.void,
)

const windowClients = attempt("The open pages could not be listed.", () =>
  self.clients.matchAll({ type: "window", includeUncontrolled: true }),
)

self.addEventListener("push", (event) => {
  let data: unknown
  try {
    data = event.data?.json()
  } catch {
    data = null
  }
  const payload = safeNotificationPayload(data, self.location.origin)
  event.waitUntil(
    runWorkerEffect(
      Effect.gen(function* () {
        yield* attempt("The notification could not be shown.", () =>
          self.registration.showNotification(payload.title, {
            body: payload.body,
            icon: "/icon-192.png",
            badge: "/notification-badge.svg",
            tag: payload.tag,
            data: { url: payload.url },
          }),
        )
        const clients = yield* windowClients
        if (clients.some((client) => client.visibilityState === "visible")) yield* clearBadge
        else if ("setAppBadge" in self.navigator) {
          yield* attempt("The badge could not be set.", () => self.navigator.setAppBadge()).pipe(
            Effect.ignore,
          )
        }
      }),
    ),
  )
})

// The push service can rotate or expire a subscription. Resubscribe with the same server key so
// push keeps working. The open app syncs the new endpoint to the account on its next load, because
// the server only accepts subscription changes from an authenticated page.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    runWorkerEffect(
      Effect.gen(function* () {
        const applicationServerKey = event.oldSubscription?.options.applicationServerKey
        if (!applicationServerKey || event.newSubscription) return
        const pushManager = self.registration.pushManager
        if ((yield* attempt("Push is unavailable.", () => pushManager.getSubscription())) !== null)
          return
        yield* attempt("Push could not resubscribe.", () =>
          pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }),
        )
      }).pipe(Effect.ignore),
    ),
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const payload = safeNotificationPayload(event.notification.data, self.location.origin)
  const target = new URL(payload.url, self.location.origin)
  event.waitUntil(
    runWorkerEffect(
      Effect.gen(function* () {
        yield* clearBadge
        const clients = yield* windowClients
        const current = clients.find((client) => client.url === target.href)
        // Do not navigate an unrelated tab away from an unfinished post.
        if (current) yield* attempt("The page could not be focused.", () => current.focus())
        else yield* attempt("The page could not open.", () => self.clients.openWindow(target.href))
      }),
    ),
  )
})
