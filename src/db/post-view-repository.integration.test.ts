import { afterEach, describe, expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { createPost, createUser } from "./factories"
import { incrementPostViewCount } from "./post-view-repository"
import { posts, postViewCounts, user } from "./schema"
import { createMigratedTestDatabase, testDatabaseLayer } from "./test-database"

const databases: ReturnType<typeof createMigratedTestDatabase>[] = []

afterEach(() => {
  for (const database of databases) database.$client.close()
  databases.length = 0
})

describe("post view repository", () => {
  effectTest("increments a post's aggregate count atomically", () =>
    Effect.gen(function* () {
      const database = createMigratedTestDatabase()
      databases.push(database)
      database.insert(user).values(createUser()).run()
      database
        .insert(posts)
        .values(createPost({ id: "viewed-post", status: "published", publishedAt: new Date() }))
        .run()

      yield* Effect.all(
        Array.from({ length: 10 }, () =>
          incrementPostViewCount("viewed-post").pipe(Effect.provide(testDatabaseLayer(database))),
        ),
        { concurrency: "unbounded" },
      )
      expect(database.select().from(postViewCounts).get()).toEqual({
        postId: "viewed-post",
        viewCount: 10,
      })
    }),
  )
})
