import { describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { utcDate } from "@/tests/test-time"

import { createPost, createUser } from "./factories"
import { incrementPostViewCount } from "./post-view-repository"
import { posts, postViewCounts, user } from "./schema"
import { migratedTestDatabaseLayer, TestSqlite } from "./test-database"

describe("post view repository", () => {
  effectTest(
    "increments a post's aggregate count atomically",
    () =>
      Effect.gen(function* () {
        const database = yield* TestSqlite
        database.insert(user).values(createUser()).run()
        database
          .insert(posts)
          .values(
            createPost({
              id: "viewed-post",
              status: "published",
              publishedAt: utcDate("2026-01-01T00:00:00.000Z"),
            }),
          )
          .run()

        yield* Effect.all(
          Array.from({ length: 10 }, () => incrementPostViewCount("viewed-post")),
          { concurrency: "unbounded" },
        )
        expect(database.select().from(postViewCounts).get()).toEqual({
          postId: "viewed-post",
          viewCount: 10,
        })
      }),
    { layer: migratedTestDatabaseLayer },
  )
})
