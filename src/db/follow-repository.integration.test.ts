import { afterEach, describe, expect } from "bun:test"

import { eq } from "drizzle-orm"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createUser } from "./factories"
import { followRepository } from "./follow-repository"
import { profiles, tags, user } from "./schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "./test-database"

let close: (() => void) | undefined

afterEach(() => {
  close?.()
  close = undefined
})

describe("follow repository", () => {
  effectTest("sets and clears user and tag follows idempotently", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values([
          createUser({ id: "viewer", email: "viewer@example.com" }),
          createUser({ id: "author", email: "author@example.com" }),
        ])
        .run()
      database
        .insert(profiles)
        .values({ userId: "author", username: "Author", normalizedUsername: "author" })
        .run()
      database.insert(tags).values({ id: "art", displayName: "Art", normalizedName: "art" }).run()
      yield* Effect.gen(function* () {
        const repository = followRepository

        const userFollow = yield* repository.findUserFollow("viewer", "author")
        expect(userFollow).toEqual({
          targetId: "author",
          following: false,
        })
        const tagFollow = yield* repository.findTagFollow("viewer", "art")
        expect(tagFollow).toEqual({
          targetId: "art",
          following: false,
        })

        yield* repository.setUserFollow("viewer", "author", true)
        yield* repository.setUserFollow("viewer", "author", true)
        yield* repository.setTagFollow("viewer", "art", true)
        yield* repository.setTagFollow("viewer", "art", true)

        const followedUser = yield* repository.findUserFollow("viewer", "author")
        expect(followedUser).toEqual({
          targetId: "author",
          following: true,
        })
        const followedTag = yield* repository.findTagFollow("viewer", "art")
        expect(followedTag).toEqual({
          targetId: "art",
          following: true,
        })

        yield* repository.setUserFollow("viewer", "author", false)
        yield* repository.setTagFollow("viewer", "art", false)

        const unfollowedUser = yield* repository.findUserFollow("viewer", "author")
        expect(unfollowedUser?.following).toBe(false)
        const unfollowedTag = yield* repository.findTagFollow("viewer", "art")
        expect(unfollowedTag?.following).toBe(false)
      }).pipe(Effect.provide(testDatabaseLayer(database)))
    }),
  )
  effectTest("hides banned accounts from follow lookups until the ban expires", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      close = () => {
        database.$client.close()
      }
      database
        .insert(user)
        .values([
          createUser({ id: "viewer", email: "viewer@example.com" }),
          createUser({ id: "banned", email: "banned@example.com", banned: true }),
        ])
        .run()
      database
        .insert(profiles)
        .values({ userId: "banned", username: "Banned", normalizedUsername: "banned" })
        .run()
      yield* Effect.gen(function* () {
        const repository = followRepository

        const bannedFollow = yield* repository.findUserFollow("viewer", "banned")
        expect(bannedFollow).toBeNull()

        database
          .update(user)
          .set({ banExpires: new Date(Date.now() - 60_000) })
          .where(eq(user.id, "banned"))
          .run()

        const expiredBanFollow = yield* repository.findUserFollow("viewer", "banned")
        expect(expiredBanFollow).toEqual({
          targetId: "banned",
          following: false,
        })
      }).pipe(Effect.provide(testDatabaseLayer(database)))
    }),
  )
})
