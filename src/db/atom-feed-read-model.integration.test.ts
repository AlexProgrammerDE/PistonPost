import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { currentDate, utcDate } from "@/tests/test-time"

import { listPublicAtomFeedRecords } from "./atom-feed-read-model"
import { createPost, createUser } from "./factories"
import { posts, profiles, user } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

describe("Atom feed read model", () => {
  effectTest(
    "returns only recent public posts from search-indexable authors",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        const now = yield* currentDate
        database
          .insert(user)
          .values([
            createUser({ id: "trusted", email: "trusted@example.com" }),
            createUser({
              id: "probation",
              email: "probation@example.com",
              createdAt: now,
              updatedAt: now,
            }),
            createUser({
              id: "admin",
              email: "admin@example.com",
              emailVerified: false,
              role: "admin",
              createdAt: now,
              updatedAt: now,
            }),
          ])
          .run()
        database
          .insert(profiles)
          .values([
            { userId: "trusted", username: "Trusted", normalizedUsername: "trusted" },
            { userId: "probation", username: "Probation", normalizedUsername: "probation" },
            { userId: "admin", username: "Admin", normalizedUsername: "admin" },
          ])
          .run()
        database
          .insert(posts)
          .values([
            createPost({
              id: "probation-post",
              authorId: "probation",
              status: "published",
              publishedAt: utcDate("2026-07-19T12:00:00.000Z"),
            }),
            createPost({
              id: "unlisted-post",
              authorId: "trusted",
              status: "published",
              visibility: "unlisted",
              publishedAt: utcDate("2026-07-19T11:00:00.000Z"),
            }),
            createPost({
              id: "admin-post",
              authorId: "admin",
              status: "published",
              publishedAt: utcDate("2026-07-19T10:00:00.000Z"),
            }),
            createPost({
              id: "trusted-post",
              authorId: "trusted",
              status: "published",
              publishedAt: utcDate("2026-07-18T10:00:00.000Z"),
            }),
            createPost({ id: "draft-post", authorId: "trusted", status: "draft" }),
          ])
          .run()

        const records = yield* listPublicAtomFeedRecords()

        expect(records.map((record) => record.id)).toEqual(["admin-post", "trusted-post"])
        expect(records.map((record) => record.author.normalizedUsername)).toEqual([
          "admin",
          "trusted",
        ])
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
