import { and, asc, count, countDistinct, desc, eq, inArray, lt, ne, or, sql } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { DateTime, Effect, Number } from "effect"

import type { PublicPostCursor } from "@/domain/model"
import { isSearchIndexingTrusted, searchIndexingTrustCondition } from "@/lib/search-indexing"

import { notBannedAccount } from "./account-ban"
import { databaseOperation } from "./database-service"
import type * as databaseSchema from "./schema"
import {
  comments,
  mediaAssets,
  postMedia,
  postTags,
  postViewCounts,
  posts,
  profiles,
  reactions,
  tagFollows,
  tags,
  user,
  userFollows,
} from "./schema"

type ReadDatabase = BaseSQLiteDatabase<"sync" | "async", unknown, typeof databaseSchema>

export type PublicPostMedia = {
  readonly id: string
  readonly kind: "image" | "video" | "avatar"
  readonly width: number | null
  readonly height: number | null
  readonly duration: number | null
  readonly altText: string | null
  readonly placeholderColor?: string | null
}

export type PublicPostRead = {
  readonly id: string
  readonly type: "text" | "images" | "video"
  readonly title: string
  readonly textContent: string | null
  readonly visibility: "public" | "unlisted"
  readonly publishedAt: Date
  readonly updatedAt: Date
  readonly author: {
    readonly id: string
    readonly username: string
    readonly normalizedUsername: string
    readonly name: string
    readonly image: string | null
    readonly searchIndexable: boolean
  }
  readonly media: readonly PublicPostMedia[]
  readonly tags: readonly { readonly slug: string; readonly name: string }[]
  readonly viewCount: number
  readonly commentCount: number
  readonly heartCount: number
  readonly structuredComments?: readonly {
    readonly id: string
    readonly content: string
    readonly createdAt: Date
    readonly updatedAt: Date
    readonly authorName: string
    readonly authorUsername: string
    readonly authorNormalizedUsername: string
  }[]
}

export type PublicFeedInput = {
  readonly cursor: PublicPostCursor | null
  readonly limit: number
  readonly tag?: string
  readonly username?: string
  readonly followingUserId?: string
}

export type PublicFeedPage = {
  readonly posts: readonly PublicPostRead[]
  readonly nextCursor: PublicPostCursor | null
}

export type PublicPostSitemapRecord = {
  readonly id: string
  readonly title: string
  readonly type: "text" | "images" | "video"
  readonly publishedAt: Date
  readonly updatedAt: Date
  readonly media: readonly {
    readonly id: string
    readonly kind: "image" | "video" | "avatar"
    readonly duration: number | null
  }[]
}

type MutablePublicPostSitemapRecord = Omit<PublicPostSitemapRecord, "media"> & {
  media: PublicPostSitemapRecord["media"][number][]
}

export type PublicProfileSitemapRecord = {
  readonly username: string
  readonly updatedAt: Date
}

export type PublicTagSitemapRecord = {
  readonly tag: string
  readonly updatedAt: Date
}

export type PublishedPostTrackingContext = {
  readonly id: string
  readonly type: "text" | "images" | "video"
  readonly visibility: "public" | "unlisted"
}

export const listViewerFeedHeartPostIds = Effect.fn("listViewerFeedHeartPostIds")(function* (
  database: ReadDatabase,
  viewerId: string,
  postIds: readonly string[],
) {
  if (postIds.length === 0) return []

  const hearts = yield* databaseOperation("getFeedHeartStates.heartPostIds", () =>
    database
      .select({ postId: reactions.postId })
      .from(reactions)
      .innerJoin(posts, eq(posts.id, reactions.postId))
      .where(
        and(
          eq(reactions.userId, viewerId),
          inArray(reactions.postId, postIds),
          eq(posts.status, "published"),
          // Owners also see hearts on their own unlisted posts, which their profile lists.
          or(eq(posts.visibility, "public"), eq(posts.authorId, viewerId)),
        ),
      ),
  )
  return hearts.map((heart) => heart.postId)
})

/**
 * Counts the hearts on a post. Hearts from banned accounts do not count while the ban applies,
 * matching comment and follower counts.
 */
export const countPostHearts = Effect.fn("countPostHearts")(function* (
  database: ReadDatabase,
  postId: string,
) {
  const aggregate = yield* databaseOperation("setHeart.aggregate", () =>
    database
      .select({ value: count() })
      .from(reactions)
      .where(and(eq(reactions.postId, postId), notBannedAccount(reactions.userId)))
      .get(),
  )
  return aggregate?.value ?? 0
})

type BasePostRow = {
  readonly id: string
  readonly type: "text" | "images" | "video"
  readonly title: string
  readonly textContent: string | null
  readonly visibility: "public" | "unlisted"
  readonly publishedAt: Date
  readonly updatedAt: Date
  readonly authorId: string
  readonly authorUsername: string
  readonly authorNormalizedUsername: string
  readonly authorName: string
  readonly authorImage: string | null
  readonly authorCreatedAt: Date
  readonly authorEmailVerified: boolean
  readonly authorRole: string | null
  readonly viewCount: number
}

export const listPublicPostReads = Effect.fn("listPublicPostReads")(function* (
  database: ReadDatabase,
  input: PublicFeedInput,
) {
  const limit = Number.clamp(input.limit, { minimum: 1, maximum: 30 })
  const cursorFilter = input.cursor
    ? or(
        lt(posts.publishedAt, input.cursor.publishedAt),
        and(eq(posts.publishedAt, input.cursor.publishedAt), lt(posts.id, input.cursor.id)),
      )
    : undefined
  const tagFilter = input.tag
    ? sql`exists (
        select 1 from ${postTags}
        inner join ${tags} on ${tags.id} = ${postTags.tagId}
        where ${postTags.postId} = ${posts.id}
          and ${tags.normalizedName} = ${input.tag}
      )`
    : undefined
  const followingFilter = input.followingUserId
    ? sql`(
        exists (
          select 1 from ${userFollows}
          where ${userFollows.followerId} = ${input.followingUserId}
            and ${userFollows.followedUserId} = ${posts.authorId}
        )
        or exists (
          select 1 from ${postTags}
          inner join ${tagFollows} on ${tagFollows.tagId} = ${postTags.tagId}
          where ${postTags.postId} = ${posts.id}
            and ${tagFollows.userId} = ${input.followingUserId}
        )
      )`
    : undefined
  // Followed tags would otherwise bring the viewer's own posts into their following feed.
  const followingAuthorFilter = input.followingUserId
    ? ne(posts.authorId, input.followingUserId)
    : undefined

  const postRows = yield* databaseOperation("listPublicPostReads.posts", () =>
    database
      .select({
        id: posts.id,
        type: posts.type,
        title: posts.title,
        textContent: posts.textContent,
        visibility: posts.visibility,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        authorId: posts.authorId,
        authorUsername: profiles.username,
        authorNormalizedUsername: profiles.normalizedUsername,
        authorName: user.name,
        authorImage: user.image,
        authorCreatedAt: user.createdAt,
        authorEmailVerified: user.emailVerified,
        authorRole: user.role,
        viewCount: sql<number>`coalesce(${postViewCounts.viewCount}, 0)`,
      })
      .from(posts)
      .innerJoin(user, eq(user.id, posts.authorId))
      .innerJoin(profiles, eq(profiles.userId, posts.authorId))
      .leftJoin(postViewCounts, eq(postViewCounts.postId, posts.id))
      .where(
        and(
          eq(posts.status, "published"),
          eq(posts.visibility, "public"),
          notBannedAccount(posts.authorId),
          cursorFilter,
          tagFilter,
          followingFilter,
          followingAuthorFilter,
          input.username ? eq(profiles.normalizedUsername, input.username) : undefined,
        ),
      )
      .orderBy(desc(posts.publishedAt), desc(posts.id))
      .limit(limit + 1),
  )

  const visibleRows: BasePostRow[] = postRows
    .slice(0, limit)
    .filter((row): row is typeof row & { publishedAt: Date } => row.publishedAt !== null)
  const reads = yield* hydratePublicPosts(database, visibleRows)

  const last = reads.at(-1)
  const page: PublicFeedPage = {
    posts: reads,
    nextCursor:
      postRows.length > limit && last ? { publishedAt: last.publishedAt, id: last.id } : null,
  }
  return page
})

export const getPublishedPostRead = Effect.fn("getPublishedPostRead")(function* (
  database: ReadDatabase,
  id: string,
) {
  const row = yield* databaseOperation("getPublishedPostRead.post", () =>
    database
      .select({
        id: posts.id,
        type: posts.type,
        title: posts.title,
        textContent: posts.textContent,
        visibility: posts.visibility,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        authorId: posts.authorId,
        authorUsername: profiles.username,
        authorNormalizedUsername: profiles.normalizedUsername,
        authorName: user.name,
        authorImage: user.image,
        authorCreatedAt: user.createdAt,
        authorEmailVerified: user.emailVerified,
        authorRole: user.role,
        viewCount: sql<number>`coalesce(${postViewCounts.viewCount}, 0)`,
      })
      .from(posts)
      .innerJoin(user, eq(user.id, posts.authorId))
      .innerJoin(profiles, eq(profiles.userId, posts.authorId))
      .leftJoin(postViewCounts, eq(postViewCounts.postId, posts.id))
      .where(and(eq(posts.id, id), eq(posts.status, "published"), notBannedAccount(posts.authorId)))
      .get(),
  )

  if (!row?.publishedAt) return null
  // The comment query needs only the post ID, so run it beside hydration to save a D1 round trip.
  const [hydrated, structuredComments] = yield* Effect.all(
    [
      hydratePublicPosts(database, [{ ...row, publishedAt: row.publishedAt }]),
      databaseOperation("getPublishedPostRead.comments", () =>
        database
          .select({
            id: comments.id,
            parentId: comments.parentId,
            content: comments.content,
            createdAt: comments.createdAt,
            updatedAt: comments.updatedAt,
            authorName: user.name,
            authorUsername: profiles.username,
            authorNormalizedUsername: profiles.normalizedUsername,
          })
          .from(comments)
          .innerJoin(user, eq(user.id, comments.authorId))
          .innerJoin(profiles, eq(profiles.userId, comments.authorId))
          .where(
            and(
              eq(comments.postId, row.id),
              eq(comments.status, "published"),
              notBannedAccount(comments.authorId),
            ),
          )
          .orderBy(desc(comments.createdAt), desc(comments.id))
          .limit(25),
      ),
    ],
    { concurrency: "unbounded" },
  )
  const post = hydrated[0]
  if (!post) return null
  return { ...post, structuredComments }
})

export const getPublishedPostTrackingContext = Effect.fn("getPublishedPostTrackingContext")(
  function* (database: ReadDatabase, id: string) {
    const post: PublishedPostTrackingContext | undefined = yield* databaseOperation(
      "getPublishedPostTrackingContext.post",
      () =>
        database
          .select({ id: posts.id, type: posts.type, visibility: posts.visibility })
          .from(posts)
          .where(
            and(eq(posts.id, id), eq(posts.status, "published"), notBannedAccount(posts.authorId)),
          )
          .get(),
    )
    return post ?? null
  },
)

export const getPublicProfileRead = Effect.fn("getPublicProfileRead")(function* (
  database: ReadDatabase,
  username: string,
) {
  const now = yield* DateTime.nowAsDate
  const profile = yield* databaseOperation("getPublicProfileRead.profile", () =>
    database
      .select({
        userId: profiles.userId,
        username: profiles.username,
        normalizedUsername: profiles.normalizedUsername,
        name: user.name,
        bio: profiles.bio,
        website: profiles.website,
        location: profiles.location,
        image: user.image,
        createdAt: profiles.createdAt,
        updatedAt: profiles.updatedAt,
        accountCreatedAt: user.createdAt,
        emailVerified: user.emailVerified,
        role: user.role,
      })
      .from(profiles)
      .innerJoin(user, eq(user.id, profiles.userId))
      .where(
        and(
          eq(profiles.normalizedUsername, username.toLocaleLowerCase("en-US")),
          notBannedAccount(profiles.userId),
        ),
      )
      .get(),
  )
  if (!profile) return null

  const [postCount, followerCount, recentPosts] = yield* Effect.all(
    [
      databaseOperation("getPublicProfileRead.postCount", () =>
        database
          .select({ value: count() })
          .from(posts)
          .where(
            and(
              eq(posts.authorId, profile.userId),
              eq(posts.status, "published"),
              eq(posts.visibility, "public"),
            ),
          )
          .get(),
      ),
      databaseOperation("getPublicProfileRead.followerCount", () =>
        database
          .select({ value: count() })
          .from(userFollows)
          .where(
            and(
              eq(userFollows.followedUserId, profile.userId),
              notBannedAccount(userFollows.followerId),
            ),
          )
          .get(),
      ),
      databaseOperation("getPublicProfileRead.recentPosts", () =>
        database
          .select({ id: posts.id, title: posts.title, publishedAt: posts.publishedAt })
          .from(posts)
          .where(
            and(
              eq(posts.authorId, profile.userId),
              eq(posts.status, "published"),
              eq(posts.visibility, "public"),
            ),
          )
          .orderBy(desc(posts.publishedAt), desc(posts.id))
          .limit(10),
      ),
    ],
    { concurrency: "unbounded" },
  )

  return {
    userId: profile.userId,
    username: profile.username,
    normalizedUsername: profile.normalizedUsername,
    name: profile.name,
    bio: profile.bio,
    website: profile.website,
    location: profile.location,
    image: profile.image,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    postCount: postCount?.value ?? 0,
    followerCount: followerCount?.value ?? 0,
    recentPosts: recentPosts.filter(
      (post): post is typeof post & { publishedAt: Date } => post.publishedAt !== null,
    ),
    searchIndexable: isSearchIndexingTrusted(
      {
        createdAt: profile.accountCreatedAt,
        emailVerified: profile.emailVerified,
        role: profile.role,
      },
      now,
    ),
  }
})

export const getPublicTagRead = Effect.fn("getPublicTagRead")(function* (
  database: ReadDatabase,
  normalizedName: string,
) {
  const now = yield* DateTime.nowAsDate
  const tag = yield* databaseOperation("getPublicTagRead.tag", () =>
    database
      .select({ id: tags.id, displayName: tags.displayName, normalizedName: tags.normalizedName })
      .from(tags)
      .where(eq(tags.normalizedName, normalizedName))
      .get(),
  )
  if (!tag) return null

  const [publicPost, trustedPost] = yield* Effect.all(
    [
      databaseOperation("getPublicTagRead.publicPost", () =>
        database
          .select({ id: posts.id })
          .from(postTags)
          .innerJoin(posts, eq(posts.id, postTags.postId))
          .where(
            and(
              eq(postTags.tagId, tag.id),
              eq(posts.status, "published"),
              eq(posts.visibility, "public"),
              notBannedAccount(posts.authorId),
            ),
          )
          .limit(1)
          .get(),
      ),
      databaseOperation("getPublicTagRead.trustedPost", () =>
        database
          .select({ id: posts.id })
          .from(postTags)
          .innerJoin(posts, eq(posts.id, postTags.postId))
          .innerJoin(user, eq(user.id, posts.authorId))
          .where(
            and(
              eq(postTags.tagId, tag.id),
              eq(posts.status, "published"),
              eq(posts.visibility, "public"),
              notBannedAccount(posts.authorId),
              searchIndexingTrustCondition(now),
            ),
          )
          .limit(1)
          .get(),
      ),
    ],
    { concurrency: "unbounded" },
  )

  return publicPost ? { ...tag, searchIndexable: trustedPost !== undefined } : null
})

function sitemapProfileCondition(now: Date) {
  return and(
    searchIndexingTrustCondition(now),
    notBannedAccount(profiles.userId),
    sql`exists (
      select 1 from ${posts} sitemap_posts
      where sitemap_posts.author_id = ${profiles.userId}
        and sitemap_posts.status = 'published'
        and sitemap_posts.visibility = 'public'
    )`,
    // A username made only of dots resolves to another path, such as /user/ or /.
    sql`trim(${profiles.normalizedUsername}, '.') <> ''`,
  )
}

function sitemapTagCondition(now: Date) {
  return and(
    eq(posts.status, "published"),
    eq(posts.visibility, "public"),
    searchIndexingTrustCondition(now),
    notBannedAccount(posts.authorId),
    // Legacy tags made only of dots resolve to another path, such as /tag/ or /.
    sql`trim(${tags.normalizedName}, '.') <> ''`,
  )
}

export const getPublicSitemapCounts = Effect.fn("getPublicSitemapCounts")(function* (
  database: ReadDatabase,
) {
  const now = yield* DateTime.nowAsDate
  const [postCount, profileCount, tagCount] = yield* Effect.all(
    [
      databaseOperation("getPublicSitemapCounts.posts", () =>
        database
          .select({ value: count() })
          .from(posts)
          .innerJoin(user, eq(user.id, posts.authorId))
          .where(
            and(
              eq(posts.status, "published"),
              eq(posts.visibility, "public"),
              searchIndexingTrustCondition(now),
              notBannedAccount(posts.authorId),
            ),
          )
          .get(),
      ),
      databaseOperation("getPublicSitemapCounts.profiles", () =>
        database
          .select({ value: count() })
          .from(profiles)
          .innerJoin(user, eq(user.id, profiles.userId))
          .where(sitemapProfileCondition(now))
          .get(),
      ),
      databaseOperation("getPublicSitemapCounts.tags", () =>
        database
          .select({ value: countDistinct(tags.id) })
          .from(tags)
          .innerJoin(postTags, eq(postTags.tagId, tags.id))
          .innerJoin(posts, eq(posts.id, postTags.postId))
          .innerJoin(user, eq(user.id, posts.authorId))
          .where(sitemapTagCondition(now))
          .get(),
      ),
    ],
    { concurrency: "unbounded" },
  )
  return {
    posts: postCount?.value ?? 0,
    profiles: profileCount?.value ?? 0,
    tags: tagCount?.value ?? 0,
  }
})

/*
 * Sitemap pages are numbered and use OFFSET, so each list sorts by values that do not change after
 * an entry joins it: oldest first by publish time, account creation, or tag creation. Edits only
 * change `lastmod`, so they never move an entry to another page. New entries mostly join the last
 * page, because posts, accounts that leave search probation, and new tags are recent. Removing an
 * entry shifts later entries back by one, so a crawler can miss one until its next visit.
 */
export const listPublicPostSitemapRecords = Effect.fn("listPublicPostSitemapRecords")(function* (
  database: ReadDatabase,
  offset: number,
  limit: number,
) {
  const now = yield* DateTime.nowAsDate
  const sitemapPosts = database
    .select({
      id: posts.id,
      title: posts.title,
      type: posts.type,
      publishedAt: posts.publishedAt,
      updatedAt: posts.updatedAt,
    })
    .from(posts)
    .innerJoin(user, eq(user.id, posts.authorId))
    .where(
      and(
        eq(posts.status, "published"),
        eq(posts.visibility, "public"),
        searchIndexingTrustCondition(now),
        notBannedAccount(posts.authorId),
      ),
    )
    .orderBy(asc(posts.publishedAt), asc(posts.id))
    .limit(limit)
    .offset(offset)
    .as("sitemap_posts_page")
  const rows = yield* databaseOperation("listPublicPostSitemapRecords.rows", () =>
    database
      .select({
        id: sitemapPosts.id,
        title: sitemapPosts.title,
        type: sitemapPosts.type,
        publishedAt: sitemapPosts.publishedAt,
        updatedAt: sitemapPosts.updatedAt,
        mediaId: mediaAssets.id,
        mediaKind: mediaAssets.kind,
        mediaDuration: mediaAssets.duration,
      })
      .from(sitemapPosts)
      .leftJoin(postMedia, eq(postMedia.postId, sitemapPosts.id))
      .leftJoin(
        mediaAssets,
        and(eq(mediaAssets.id, postMedia.mediaId), eq(mediaAssets.status, "ready")),
      )
      .orderBy(asc(sitemapPosts.publishedAt), asc(sitemapPosts.id), postMedia.ordinal),
  )

  const records = new Map<string, MutablePublicPostSitemapRecord>()
  for (const row of rows) {
    if (row.publishedAt === null) continue

    let record = records.get(row.id)
    if (!record) {
      record = {
        id: row.id,
        title: row.title,
        type: row.type,
        publishedAt: row.publishedAt,
        updatedAt: row.updatedAt,
        media: [],
      }
      records.set(row.id, record)
    }

    if (row.mediaId !== null && row.mediaKind !== null) {
      record.media.push({
        id: row.mediaId,
        kind: row.mediaKind,
        duration: row.mediaDuration,
      })
    }
  }

  const result: readonly PublicPostSitemapRecord[] = [...records.values()]
  return result
})

export const listPublicProfileSitemapRecords = Effect.fn("listPublicProfileSitemapRecords")(
  function* (database: ReadDatabase, offset: number, limit: number) {
    const now = yield* DateTime.nowAsDate
    // A profile page lists the author's posts, so it changes when one of them changes.
    const lastModified = sql<number>`max(
    ${profiles.updatedAt},
    coalesce((
      select max(profile_posts.updated_at) from ${posts} profile_posts
      where profile_posts.author_id = ${profiles.userId}
        and profile_posts.status = 'published'
        and profile_posts.visibility = 'public'
    ), ${profiles.updatedAt})
  )`
    const rows = yield* databaseOperation("listPublicProfileSitemapRecords.rows", () =>
      database
        .select({ username: profiles.normalizedUsername, updatedAt: lastModified })
        .from(profiles)
        .innerJoin(user, eq(user.id, profiles.userId))
        .where(sitemapProfileCondition(now))
        .orderBy(asc(user.createdAt), asc(profiles.userId))
        .limit(limit)
        .offset(offset),
    )
    return rows.map((row): PublicProfileSitemapRecord => ({
      username: row.username,
      updatedAt: sitemapDate(row.updatedAt),
    }))
  },
)

export const listPublicTagSitemapRecords = Effect.fn("listPublicTagSitemapRecords")(function* (
  database: ReadDatabase,
  offset: number,
  limit: number,
) {
  const now = yield* DateTime.nowAsDate
  const lastModified = sql<number>`max(${posts.updatedAt})`
  const rows = yield* databaseOperation("listPublicTagSitemapRecords.rows", () =>
    database
      .select({ tag: tags.normalizedName, updatedAt: lastModified })
      .from(tags)
      .innerJoin(postTags, eq(postTags.tagId, tags.id))
      .innerJoin(posts, eq(posts.id, postTags.postId))
      .innerJoin(user, eq(user.id, posts.authorId))
      .where(sitemapTagCondition(now))
      .groupBy(tags.id, tags.normalizedName, tags.createdAt)
      .orderBy(asc(tags.createdAt), asc(tags.id))
      .limit(limit)
      .offset(offset),
  )
  return rows.map((row): PublicTagSitemapRecord => ({
    tag: row.tag,
    updatedAt: sitemapDate(row.updatedAt),
  }))
})

/** SQLite returns aggregated timestamps as epoch milliseconds. */
function sitemapDate(epochMillis: number) {
  return DateTime.toDateUtc(DateTime.makeUnsafe(epochMillis))
}

const hydratePublicPosts = Effect.fn("hydratePublicPosts")(function* (
  database: ReadDatabase,
  postRows: readonly BasePostRow[],
) {
  const now = yield* DateTime.nowAsDate
  const postIds = postRows.map((post) => post.id)
  if (postIds.length === 0) return []

  const [mediaRows, tagRows, reactionRows, commentRows] = yield* Effect.all(
    [
      databaseOperation("hydratePublicPosts.media", () =>
        database
          .select({
            postId: postMedia.postId,
            id: mediaAssets.id,
            kind: mediaAssets.kind,
            width: mediaAssets.width,
            height: mediaAssets.height,
            duration: mediaAssets.duration,
            altText: mediaAssets.altText,
            placeholderColor: sql<
              string | null
            >`json_extract(${mediaAssets.providerMetadata}, '$.placeholderColor')`,
          })
          .from(postMedia)
          .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaId))
          .where(and(inArray(postMedia.postId, postIds), eq(mediaAssets.status, "ready")))
          .orderBy(postMedia.ordinal),
      ),
      databaseOperation("hydratePublicPosts.tags", () =>
        database
          .select({
            postId: postTags.postId,
            slug: tags.normalizedName,
            name: tags.displayName,
          })
          .from(postTags)
          .innerJoin(tags, eq(tags.id, postTags.tagId))
          .where(inArray(postTags.postId, postIds))
          .orderBy(postTags.ordinal),
      ),
      databaseOperation("hydratePublicPosts.hearts", () =>
        database
          .select({ postId: reactions.postId, count: sql<number>`count(*)` })
          .from(reactions)
          .where(and(inArray(reactions.postId, postIds), notBannedAccount(reactions.userId)))
          .groupBy(reactions.postId),
      ),
      databaseOperation("hydratePublicPosts.comments", () =>
        database
          .select({ postId: comments.postId, count: sql<number>`count(*)` })
          .from(comments)
          .where(
            and(
              inArray(comments.postId, postIds),
              eq(comments.status, "published"),
              notBannedAccount(comments.authorId),
            ),
          )
          .groupBy(comments.postId),
      ),
    ],
    { concurrency: "unbounded" },
  )

  return postRows.map<PublicPostRead>((post) => ({
    id: post.id,
    type: post.type,
    title: post.title,
    textContent: post.textContent,
    visibility: post.visibility,
    publishedAt: post.publishedAt,
    updatedAt: post.updatedAt,
    author: {
      id: post.authorId,
      username: post.authorUsername,
      normalizedUsername: post.authorNormalizedUsername,
      name: post.authorName,
      image: post.authorImage,
      searchIndexable: isSearchIndexingTrusted(
        {
          createdAt: post.authorCreatedAt,
          emailVerified: post.authorEmailVerified,
          role: post.authorRole,
        },
        now,
      ),
    },
    media: mediaRows.filter((media) => media.postId === post.id),
    tags: tagRows.filter((tag) => tag.postId === post.id),
    viewCount: post.viewCount,
    commentCount: commentRows.find((row) => row.postId === post.id)?.count ?? 0,
    heartCount: reactionRows.find((row) => row.postId === post.id)?.count ?? 0,
  }))
})
