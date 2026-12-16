import { describe, expect } from "bun:test"

import { Context, Effect, Exit, Layer } from "effect"

import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"

import {
  purgeAccountMedia,
  accountMediaPurgeLayer,
  type AccountMediaPurgeServices,
} from "./account-media-purge"

const asset = { id: "asset-one", r2Key: "users/one/image", streamUid: "stream-one" }

/** The IDs of the database records that the purge deleted. */
class DeletedRecords extends Context.Service<DeletedRecords, string[]>()(
  "pistonpost/server/account-media-purge.test/DeletedRecords",
) {}

/** The purge over test providers. It records each deleted database record in `DeletedRecords`. */
function purgeLayer(providers: Omit<AccountMediaPurgeServices, "deleteRecord">) {
  return Layer.unwrap(
    Effect.sync(() => {
      const deleted: string[] = []
      return Layer.merge(
        accountMediaPurgeLayer({
          ...providers,
          deleteRecord: (id) => {
            deleted.push(id)
            return Promise.resolve()
          },
        }),
        Layer.succeed(DeletedRecords)(deleted),
      )
    }),
  )
}

describe("account media purge", () => {
  effectTest(
    "does not remove the database record until both providers succeed",
    () =>
      Effect.gen(function* () {
        const first = yield* purgeAccountMedia([asset]).pipe(Effect.exit)
        const deleted = yield* DeletedRecords

        expect(Exit.isFailure(first)).toBe(true)
        expect(deleted).toEqual([])
      }),
    {
      layer: purgeLayer({
        deleteR2: () => Promise.resolve(),
        deleteStream: () => failedRequest(new Error("temporary Stream failure")),
      }),
    },
  )

  effectTest(
    "is safe to resume when Stream already removed its video",
    () =>
      Effect.gen(function* () {
        yield* purgeAccountMedia([asset])
        const deleted = yield* DeletedRecords

        expect(deleted).toEqual([asset.id])
      }),
    {
      layer: purgeLayer({
        deleteR2: () => Promise.resolve(),
        deleteStream: () =>
          failedRequest(
            Object.assign(new Error("Video not found"), {
              name: "NotFoundError",
              code: 10_003,
              statusCode: 404,
            }),
          ),
      }),
    },
  )

  effectTest(
    "purges the remaining assets when one asset fails, then reports the failure",
    () =>
      Effect.gen(function* () {
        const assets = [
          { id: "asset-one", r2Key: "users/one/a", streamUid: null },
          { id: "asset-two", r2Key: "users/one/b", streamUid: null },
          { id: "asset-three", r2Key: "users/one/c", streamUid: null },
        ]
        const error = yield* purgeAccountMedia(assets).pipe(Effect.flip)
        const deleted = yield* DeletedRecords

        expect(error).toMatchObject({ assetId: "asset-one", operation: "r2" })
        expect(deleted.toSorted()).toEqual(["asset-three", "asset-two"])
      }),
    {
      layer: purgeLayer({
        deleteR2: (key) =>
          key === "users/one/a"
            ? failedRequest(new Error("temporary R2 failure"))
            : Promise.resolve(),
        deleteStream: () => Promise.resolve(),
      }),
    },
  )
})
