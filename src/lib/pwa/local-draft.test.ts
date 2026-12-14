import { beforeEach, describe, expect } from "bun:test"

import { Effect } from "effect"
import { KeyValueStore } from "effect/persistence"
import { TestClock } from "effect/testing"

import { effectTest } from "@/tests/effect-test"

import {
  readLocalDraft,
  reconcileDraftAccount,
  removeLocalDraft,
  saveLocalDraft,
  type DraftValues,
} from "./local-draft"

const entries = new Map<string, string>()
const storage: Storage = {
  get length() {
    return entries.size
  },
  clear: () => {
    entries.clear()
  },
  getItem: (key) => entries.get(key) ?? null,
  key: (index) => [...entries.keys()][index] ?? null,
  removeItem: (key) => {
    entries.delete(key)
  },
  setItem: (key, value) => {
    entries.set(key, value)
  },
}
beforeEach(() => {
  storage.clear()
})

const NOW = 1_800_000_000_000
const WEEK = 7 * 24 * 60 * 60 * 1000

const options = { layer: KeyValueStore.layerStorage(() => storage), testServices: true } as const

const readAt = (userId: string, time: number) =>
  TestClock.setTime(time).pipe(Effect.andThen(readLocalDraft(userId)))

const values: DraftValues = {
  type: "text",
  title: "A draft",
  textContent: "Keep this",
  tags: ["notes"],
  visibility: "unlisted",
}

describe("local composer recovery", () => {
  effectTest(
    "restores only the current account's valid text and details, without media references",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW)
        yield* reconcileDraftAccount("first")
        yield* saveLocalDraft("first", {
          ...values,
          mediaId: "server-file",
          mediaIds: ["image"],
          files: [new File(["private"], "photo.png")],
        })
        const read1 = yield* readLocalDraft("first")
        expect(read1).toEqual(values)
        const read2 = yield* readLocalDraft("second")
        expect(read2).toBeNull()
        const read3 = yield* readAt("first", NOW + WEEK)
        expect(read3).toBeNull()
        const read4 = yield* readAt("first", NOW - 1)
        expect(read4).toBeNull()
      }),
    options,
  )

  effectTest(
    "clears on sign-out and prevents late saves from recreating an old account's draft",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW)
        yield* reconcileDraftAccount("first")
        yield* saveLocalDraft("first", values)
        yield* reconcileDraftAccount(null)
        yield* saveLocalDraft("first", values)
        const read5 = yield* readLocalDraft("first")
        expect(read5).toBeNull()
        yield* reconcileDraftAccount("second")
        yield* saveLocalDraft("second", values)
        yield* saveLocalDraft("first", values)
        yield* removeLocalDraft("first")
        const read6 = yield* readLocalDraft("second")
        expect(read6).toEqual(values)
        yield* reconcileDraftAccount("first")
        const read7 = yield* readLocalDraft("second")
        expect(read7).toBeNull()
      }),
    options,
  )

  effectTest(
    "removes cleared drafts and tolerates corrupt records",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW)
        yield* reconcileDraftAccount("first")
        yield* saveLocalDraft("first", values)
        yield* saveLocalDraft("first", { ...values, title: "", textContent: "", tags: [] })
        const read8 = yield* readLocalDraft("first")
        expect(read8).toBeNull()
        storage.setItem("pistonpost.composer-draft.v1", "corrupt")
        const read9 = yield* readLocalDraft("first")
        expect(read9).toBeNull()
        yield* reconcileDraftAccount("first")
        expect(storage.getItem("pistonpost.composer-draft.v1")).toBeNull()
      }),
    options,
  )

  effectTest(
    "rejects values that are not a draft",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW)
        yield* reconcileDraftAccount("first")
        const failure = yield* Effect.flip(saveLocalDraft("first", { ...values, type: "poll" }))
        expect(failure._tag).toBe("SchemaError")
      }),
    options,
  )
})
