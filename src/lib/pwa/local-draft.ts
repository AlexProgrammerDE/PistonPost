import { Clock, Effect, Option, Schema } from "effect"
import { KeyValueStore } from "effect/persistence"

const DRAFT_KEY = "pistonpost.composer-draft.v1"
const ACCOUNT_KEY = "pistonpost.local-account"
const DRAFT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export const draftValuesSchema = Schema.Struct({
  type: Schema.Literals(["text", "images", "video"]),
  title: Schema.String.check(Schema.isMaxLength(100)),
  textContent: Schema.String.check(Schema.isMaxLength(10_000)),
  tags: Schema.String.check(Schema.isMaxLength(100))
    .pipe(Schema.Array, Schema.mutable)
    .check(Schema.isMaxLength(5)),
  visibility: Schema.Literals(["public", "unlisted"]),
})
export type DraftValues = (typeof draftValuesSchema)["Type"]

const storedDraftSchema = Schema.fromJsonString(
  Schema.Struct({
    userId: Schema.String,
    updatedAt: Schema.Finite,
    values: draftValuesSchema,
  }),
)
const decodeStoredDraft = Schema.decodeUnknownOption(storedDraftSchema, { errors: "all" })
const encodeStoredDraft = Schema.encodeEffect(storedDraftSchema)

/** Reads the stored draft. Malformed or expired drafts read as none. */
const readStoredDraft = Effect.fn("LocalDraft.read")(function* (userId: string | null) {
  const store = yield* KeyValueStore.KeyValueStore
  const raw = yield* store.get(DRAFT_KEY)
  if (!raw) return { raw, draft: undefined }
  const now = yield* Clock.currentTimeMillis
  const draft = Option.getOrUndefined(decodeStoredDraft(raw))
  return draft?.userId === userId &&
    draft.updatedAt <= now &&
    now - draft.updatedAt < DRAFT_RETENTION_MS
    ? { raw, draft }
    : { raw, draft: undefined }
})

/** Records the account that uses this device and removes drafts that are not theirs. */
export const reconcileDraftAccount = Effect.fn("LocalDraft.reconcileAccount")(function* (
  userId: string | null,
) {
  const store = yield* KeyValueStore.KeyValueStore
  if (userId) yield* store.set(ACCOUNT_KEY, userId)
  else yield* store.remove(ACCOUNT_KEY)
  const { raw, draft } = yield* readStoredDraft(userId)
  // Remove invalid records along with records from other accounts.
  if (raw && !draft) yield* store.remove(DRAFT_KEY)
})

/** Reads this account's saved draft. Malformed or expired drafts never prevent composing a post. */
export const readLocalDraft = Effect.fn("LocalDraft.readValues")(function* (userId: string) {
  const { draft } = yield* readStoredDraft(userId)
  return draft?.values ?? null
})

export const removeLocalDraft = Effect.fn("LocalDraft.remove")(function* (userId: string) {
  const store = yield* KeyValueStore.KeyValueStore
  if ((yield* store.get(ACCOUNT_KEY)) === userId) yield* store.remove(DRAFT_KEY)
})

/** Saves the post text and details, never media. Fails when `input` is not valid draft values. */
export const saveLocalDraft = Effect.fn("LocalDraft.save")(function* (
  userId: string,
  input: unknown,
) {
  const store = yield* KeyValueStore.KeyValueStore
  // Prevent an unmount or another tab from restoring private data after sign-out.
  if ((yield* store.get(ACCOUNT_KEY)) !== userId) return
  const values = yield* Schema.decodeUnknownEffect(draftValuesSchema)(input, { errors: "all" })
  if (!values.title && !values.textContent && values.tags.length === 0) {
    yield* removeLocalDraft(userId)
    return
  }
  const updatedAt = yield* Clock.currentTimeMillis
  const stored = yield* encodeStoredDraft({ userId, updatedAt, values })
  yield* store.set(DRAFT_KEY, stored)
})
