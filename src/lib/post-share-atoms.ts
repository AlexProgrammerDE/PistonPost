import { Duration, Effect, Schema, Stream } from "effect"
import { Atom } from "effect/reactivity"
import { toast } from "sonner"

import { appRuntime } from "@/lib/atom-runtime"
import { shareNatively } from "@/lib/pwa/native-share"

const COPY_CONFIRMATION_DURATION = Duration.seconds(2)

class PostShareError extends Schema.TaggedError<
  PostShareError,
  { readonly brand: unique symbol }
>()("PostShareError", { cause: Schema.Unknown }) {}

/** Copies text. A failure shows the message and gives false. */
const copyToClipboard = Effect.fn("PostShare.copy")(function* (
  value: string,
  failureMessage: string,
) {
  return yield* Effect.tryPromise({
    try: () => navigator.clipboard.writeText(value),
    catch: (cause) => PostShareError.make({ cause }),
  }).pipe(
    Effect.as(true),
    Effect.catchTag("PostShareError", () =>
      Effect.sync(() => {
        toast.error(failureMessage)
        return false
      }),
    ),
  )
})

/**
 * Copies links from the share menu and confirms with a toast. The effect starts during the press,
 * which browsers require for clipboard access. Each copy runs on its own.
 */
export const copyShareLinksAtom = appRuntime.fn(
  Effect.fn("PostShare.copyLinks")(function* ({
    value,
    successMessage,
    failureMessage,
  }: {
    readonly value: string
    readonly successMessage: string
    readonly failureMessage: string
  }) {
    if (yield* copyToClipboard(value, failureMessage)) toast.success(successMessage)
  }),
  { concurrent: true },
)

/**
 * Opens the share sheet for a post. A failure suggests copying the link. The effect starts during
 * the press, which browsers require for the share sheet. Each share runs on its own.
 */
export const sharePostLinkAtom = appRuntime.fn(
  (url: string) =>
    Effect.tryPromise({
      try: () => shareNatively({ url }),
      catch: (cause) => PostShareError.make({ cause }),
    }).pipe(
      Effect.catchTag("PostShareError", () =>
        Effect.sync(() => {
          toast.error("The post could not be shared. Copy the link instead.")
        }),
      ),
    ),
  { concurrent: true },
)

/**
 * Copies a post link for one copy button. The value is true while the button confirms the copy, for
 * two seconds after the last successful copy. Each button passes its own key, so buttons for the
 * same post confirm separately. A new press restarts the confirmation.
 */
export const copyPostLinkAtom = Atom.family((_button: string) =>
  appRuntime.fn((postUrl: string) =>
    copyToClipboard(postUrl, "The link could not be copied.").pipe(
      Effect.map((copied) =>
        copied
          ? Stream.concat(
              Stream.make(true),
              Effect.sleep(COPY_CONFIRMATION_DURATION).pipe(Effect.as(false), Stream.fromEffect),
            )
          : Stream.make(false),
      ),
      Stream.unwrap,
    ),
  ),
)
