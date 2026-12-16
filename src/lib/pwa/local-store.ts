import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { randomUuid } from "@/lib/server-uuid"

import {
  isShareAvailable,
  MAX_PENDING_SHARES,
  pendingShareSchema,
  sharedContentSchema,
  SHARE_RETENTION_MS,
  type SharedContent,
} from "./share-intake"

/** The device store failed. `cause` holds the browser error when there is one. */
export class LocalStoreError extends Schema.TaggedError<
  LocalStoreError,
  { readonly brand: unique symbol }
>()("LocalStoreError", { message: Schema.String, cause: Schema.optional(Schema.Unknown) }) {}

const REQUEST_FAILED = "The local storage request failed."
const NOT_SAVED = "Local storage could not be saved."

function storeError(message: string, cause: unknown) {
  return LocalStoreError.make({ message, cause: cause ?? undefined })
}

const openDatabase = Effect.acquireRelease(
  Effect.callback<IDBDatabase, LocalStoreError>((resume) => {
    const request = indexedDB.open("pistonpost-local", 1)
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore("shares", { keyPath: "id" })
      request.result.createObjectStore("meta")
    })
    request.addEventListener("success", () => {
      resume(Effect.succeed(request.result))
    })
    request.addEventListener("error", () => {
      resume(Effect.fail(storeError(REQUEST_FAILED, request.error)))
    })
    request.addEventListener("blocked", () => {
      resume(
        Effect.fail(
          storeError("Local storage is busy. Close other PistonPost tabs and try again.", null),
        ),
      )
    })
  }),
  (database) =>
    Effect.sync(() => {
      database.close()
    }),
)

/**
 * Waits for one request. The fiber resumes inside the request's event, so the next request joins
 * the same IndexedDB transaction before it commits.
 */
function result<T>(request: IDBRequest<T>) {
  return Effect.callback<T, LocalStoreError>((resume) => {
    request.addEventListener("success", () => {
      resume(Effect.succeed(request.result))
    })
    request.addEventListener("error", () => {
      resume(Effect.fail(storeError(REQUEST_FAILED, request.error)))
    })
  })
}

/**
 * Runs `run` in one read-write transaction and waits for the transaction to commit. Every step
 * inside must be an IndexedDB request, because waiting on anything else lets the transaction commit
 * early.
 */
function transaction<A>(
  run: (shares: IDBObjectStore, meta: IDBObjectStore) => Effect.Effect<A, LocalStoreError>,
) {
  return Effect.gen(function* () {
    const database = yield* openDatabase
    const tx = database.transaction(["shares", "meta"], "readwrite")
    // Listen from the start, so the commit cannot be missed.
    const completion = yield* Effect.forkChild(
      Effect.callback<undefined, LocalStoreError>((resume) => {
        const committed = () => {
          resume(Effect.undefined)
        }
        const failed = () => {
          resume(Effect.fail(storeError(NOT_SAVED, tx.error)))
        }
        tx.addEventListener("complete", committed)
        tx.addEventListener("abort", failed)
        tx.addEventListener("error", failed)
        return Effect.sync(() => {
          tx.removeEventListener("complete", committed)
          tx.removeEventListener("abort", failed)
          tx.removeEventListener("error", failed)
        })
      }),
      { startImmediately: true },
    )
    const value = yield* run(tx.objectStore("shares"), tx.objectStore("meta"))
    yield* Fiber.join(completion)
    return value
  }).pipe(Effect.scoped)
}

const decodePendingShare = Schema.decodeUnknownResult(pendingShareSchema, { errors: "all" })

/** Visits every share with a cursor, one record at a time instead of cloning them all together. */
function forEachShare(store: IDBObjectStore, visit: (cursor: IDBCursorWithValue) => void) {
  return Effect.callback<undefined, LocalStoreError>((resume) => {
    const request = store.openCursor()
    request.addEventListener("error", () => {
      resume(Effect.fail(storeError(REQUEST_FAILED, request.error)))
    })
    request.addEventListener("success", () => {
      const cursor = request.result
      if (!cursor) {
        resume(Effect.undefined)
        return
      }
      visit(cursor)
      cursor.continue()
    })
  })
}

const cleanShares = Effect.fn("LocalStore.cleanShares")(function* (
  store: IDBObjectStore,
  userId?: string | null,
) {
  const now = yield* Clock.currentTimeMillis
  yield* forEachShare(store, (cursor) => {
    const parsed = decodePendingShare(cursor.value)
    if (
      !Result.isSuccess(parsed) ||
      parsed.success.createdAt > now ||
      now - parsed.success.createdAt >= SHARE_RETENTION_MS ||
      // A signed-out load can be an expired session, so keep owned shares until another
      // account signs in.
      (userId !== undefined &&
        userId !== null &&
        parsed.success.ownerId !== null &&
        parsed.success.ownerId !== userId)
    ) {
      cursor.delete()
    } else if (userId && parsed.success.ownerId === null) {
      // An anonymous share follows its first sign-in, then obeys account-switch cleanup.
      cursor.update({ ...parsed.success, ownerId: userId })
    }
  })
})

const dropOldestShares = Effect.fn("LocalStore.dropOldestShares")(function* (
  store: IDBObjectStore,
  keep: number,
) {
  const records: { readonly key: IDBValidKey; readonly createdAt: number }[] = []
  yield* forEachShare(store, (cursor) => {
    const parsed = decodePendingShare(cursor.value)
    records.push({
      key: cursor.primaryKey,
      createdAt: Result.isSuccess(parsed) ? parsed.success.createdAt : 0,
    })
  })
  const oldestFirst = records.toSorted((a, b) => a.createdAt - b.createdAt)
  const excess = oldestFirst.slice(0, Math.max(0, oldestFirst.length - keep))
  for (const record of excess) yield* result(store.delete(record.key))
})

const decodeOwner = Schema.decodeUnknownOption(Schema.NullOr(Schema.String))

/** Drops shares that belong to another account and records which account uses this device. */
export const reconcileLocalAccount = Effect.fn("LocalStore.reconcileAccount")(function* (
  userId: string | null,
) {
  return yield* transaction((shares, meta) =>
    Effect.gen(function* () {
      yield* cleanShares(shares, userId)
      meta.put(userId, "account")
    }),
  )
})

/** Keeps shared content on the device until the composer takes it. Returns the share ID. */
export const stageSharedContent = Effect.fn("LocalStore.stageSharedContent")(function* (
  input: SharedContent,
) {
  const content = yield* Schema.decodeEffect(sharedContentSchema)(input, { errors: "all" }).pipe(
    Effect.mapError((cause) => storeError("The shared content is not valid.", cause)),
  )
  // Take the ID and time first: inside the transaction, only IndexedDB requests may run.
  const id = yield* randomUuid
  const createdAt = yield* Clock.currentTimeMillis
  return yield* transaction((shares, meta) =>
    Effect.gen(function* () {
      yield* cleanShares(shares)
      // The newest share is the one someone is acting on, so it replaces the oldest pending one.
      if ((yield* result(shares.count())) >= MAX_PENDING_SHARES) {
        yield* dropOldestShares(shares, MAX_PENDING_SHARES - 1)
      }
      const owner: unknown = yield* result(meta.get("account"))
      shares.put({
        id,
        ownerId: Option.getOrElse(decodeOwner(owner), () => null),
        createdAt,
        content,
      })
      return id
    }),
  )
})

/** Reads one pending share for one user, or null when it is missing, expired or not theirs. */
export const readSharedContent = Effect.fn("LocalStore.readSharedContent")(function* (
  id: string,
  userId: string | null,
) {
  const now = yield* Clock.currentTimeMillis
  return yield* transaction((shares) =>
    Effect.gen(function* () {
      yield* cleanShares(shares)
      const record: unknown = yield* result(shares.get(id))
      const parsed = decodePendingShare(record)
      return Result.isSuccess(parsed) && isShareAvailable(parsed.success, userId, now)
        ? parsed.success
        : null
    }),
  )
})

export const removeSharedContent = Effect.fn("LocalStore.removeSharedContent")(function* (
  id: string,
) {
  yield* transaction((shares) => result(shares.delete(id)))
})

const PUSH_OWNER_KEY = "push-owner"

/** Returns the account that turned on push in this browser, or null when nobody is recorded. */
export const readPushOwner = transaction((_shares, meta) =>
  result(meta.get(PUSH_OWNER_KEY)).pipe(
    Effect.map((owner: unknown) => (typeof owner === "string" && owner ? owner : null)),
  ),
)

export const writePushOwner = Effect.fn("LocalStore.writePushOwner")(function* (
  userId: string | null,
) {
  yield* transaction((_shares, meta) =>
    userId ? result(meta.put(userId, PUSH_OWNER_KEY)) : result(meta.delete(PUSH_OWNER_KEY)),
  )
})
