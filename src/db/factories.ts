import { DateTime } from "effect"
import { ulid } from "ulid"

import type { Post } from "@/domain/model"

import type { user } from "./schema"

type UserInsert = typeof user.$inferInsert

const fixtureTime = DateTime.fromEpochSeconds(1_767_225_600) // 2026-01-01T00:00:00Z

export function createPost(overrides: Partial<Post> = {}): Post {
  const now = DateTime.toDateUtc(fixtureTime)
  return {
    id: ulid(now.getTime()),
    authorId: "test-user",
    type: "text",
    status: "draft",
    visibility: "public",
    title: "Test post",
    textContent: "Test post content",
    createdAt: now,
    updatedAt: now,
    publishedAt: null,
    deletedAt: null,
    moderationReason: null,
    version: 1,
    ...overrides,
  }
}

export function createUser(overrides: Partial<UserInsert> = {}): UserInsert {
  const now = DateTime.toDateUtc(fixtureTime)
  return {
    id: "test-user",
    name: "Test User",
    email: "test@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}
