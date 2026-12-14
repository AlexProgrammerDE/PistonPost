import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { Effect, Schema } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { toast } from "sonner"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { appRuntime } from "@/lib/atom-runtime"
import { removeSharedContent } from "@/lib/pwa/local-store"
import type { SharedContent } from "@/lib/pwa/share-intake"
import { sharedContentAtom } from "@/lib/pwa/shared-content-atom"

class SharedContentActionError extends Schema.TaggedError<
  SharedContentActionError,
  { readonly brand: unique symbol }
>()("SharedContentActionError", { cause: Schema.Unknown }) {}

function attempt(run: () => Promise<void>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => SharedContentActionError.make({ cause }),
  })
}

type SharedContentAction =
  | {
      readonly kind: "accept"
      readonly content: SharedContent
      readonly onImport: (content: SharedContent) => Promise<void>
    }
  | { readonly kind: "discard" }

/**
 * Adds a share to the composer or discards it, then removes it from the device. The result is true
 * once the share is handled. A failure shows a toast and leaves the share in place. The atom stays
 * alive, so a started action finishes even when the page closes.
 */
const sharedContentActionAtom = Atom.family((shareId: string) =>
  appRuntime
    .fn(
      Effect.fn("SharedContentIntake.settle")(
        function* (action: SharedContentAction) {
          if (action.kind === "accept") yield* attempt(() => action.onImport(action.content))
          yield* removeSharedContent(shareId).pipe(
            Effect.mapError((cause) => SharedContentActionError.make({ cause })),
          )
          return true
        },
        (effect, action) =>
          effect.pipe(
            Effect.catchTag("SharedContentActionError", () =>
              Effect.sync(() => {
                toast.error(
                  action.kind === "accept"
                    ? "The shared content could not be added. Try again."
                    : "The shared content could not be discarded. Try again.",
                )
                return false
              }),
            ),
          ),
      ),
    )
    .pipe(Atom.keepAlive),
)

export function SharedContentIntake({
  shareId,
  userId,
  onImport,
}: {
  shareId: string
  userId: string
  onImport: (content: SharedContent) => Promise<void>
}) {
  const result = useAtomValue(sharedContentAtom({ shareId, userId }))
  const actionAtom = sharedContentActionAtom(shareId)
  const action = useAtomValue(actionAtom)
  const settle = useAtomSet(actionAtom)
  const done = AsyncResult.isSuccess(action) && action.value
  const busy = action.waiting
  const share = AsyncResult.isSuccess(result) ? result.value : null

  if (done) return null
  const loading = AsyncResult.isInitial(result)
  return (
    <Alert>
      <AlertTitle>
        {loading
          ? "Checking shared content"
          : !share
            ? "This share is no longer available"
            : "Add your shared content?"}
      </AlertTitle>
      <AlertDescription layout="stack">
        {loading ? (
          <p>Loading what you shared…</p>
        ) : !share ? (
          <p>
            Shares expire after one hour and can belong to another account. Share again to continue.
          </p>
        ) : (
          <>
            <p>
              {share.content.files.length === 1
                ? "1 shared image. "
                : share.content.files.length > 1
                  ? `${share.content.files.length} shared images. `
                  : "Shared text or link. "}
              Adding this replaces the current composer contents. Nothing is posted until you choose
              Post it.
            </p>
            {share.content.files.length > 0 && (share.content.text || share.content.url) && (
              <p>Image posts use a title, so accompanying text and links will not be included.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  settle({ kind: "accept", content: share.content, onImport })
                }}
              >
                Add to post
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  settle({ kind: "discard" })
                }}
              >
                Discard share
              </Button>
            </div>
          </>
        )}
      </AlertDescription>
    </Alert>
  )
}
