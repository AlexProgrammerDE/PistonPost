import { useAtomSet } from "@effect/atom-react"
import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"
import { Share2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { useNativeSharing } from "@/hooks/use-native-sharing"
import { appRuntime } from "@/lib/atom-runtime"
import { sharedImageFile, shareNatively } from "@/lib/pwa/native-share"

type ShareImageState =
  | { status: "idle" }
  | { status: "preparing" }
  | { status: "ready"; file: File }

class ShareImageError extends Schema.TaggedError<
  ShareImageError,
  { readonly brand: unique symbol }
>()("ShareImageError", { cause: Schema.Unknown }) {}

/**
 * Prepares the image file on the first press and opens the share sheet on the next. Closing the
 * viewer interrupts a download that is still running, without a message.
 */
const shareImageAtom = Atom.family((src: string) =>
  appRuntime.fn(
    Effect.fn("ShareImageButton.share")(
      function* ({
        state,
        setState,
      }: {
        readonly state: ShareImageState
        readonly setState: (state: ShareImageState) => void
      }) {
        if (state.status === "preparing") return
        if (state.status === "ready") {
          const file = state.file
          yield* Effect.tryPromise({
            try: () => shareNatively({ files: [file] }),
            catch: (cause) => ShareImageError.make({ cause }),
          })
          return
        }
        setState({ status: "preparing" })
        const file = yield* sharedImageFile(src).pipe(
          Effect.mapError((cause) => ShareImageError.make({ cause })),
        )
        setState({ status: "ready", file })
      },
      (effect, { setState }) =>
        effect.pipe(
          Effect.catchTag("ShareImageError", ({ cause }) =>
            Effect.sync(() => {
              setState({ status: "idle" })
              toast.error(cause instanceof Error ? cause.message : "The image could not be shared.")
            }),
          ),
        ),
    ),
  ),
)

export function ShareImageButton({ src }: { src: string }) {
  const supported = useNativeSharing()
  const share = useAtomSet(shareImageAtom(src))
  const [state, setState] = useState<ShareImageState>({ status: "idle" })
  if (!supported) return null

  return (
    <Button
      type="button"
      variant="ghost"
      className="yarl__button"
      disabled={state.status === "preparing"}
      onClick={() => {
        share({ state, setState })
      }}
    >
      <Share2 aria-hidden="true" data-icon="inline-start" />
      {state.status === "ready"
        ? "Share image"
        : state.status === "preparing"
          ? "Preparing image"
          : "Prepare image to share"}
    </Button>
  )
}
