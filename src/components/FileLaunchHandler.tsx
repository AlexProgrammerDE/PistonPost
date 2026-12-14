import { useAtomSet } from "@effect/atom-react"
import { useNavigate } from "@tanstack/react-router"
import { Effect, Schema } from "effect"
import { useEffect, useEffectEvent } from "react"
import { toast } from "sonner"

import { appRuntime } from "@/lib/atom-runtime"
import { stageSharedContent } from "@/lib/pwa/local-store"
import { MAX_SHARED_FILES, sharedContentSchema } from "@/lib/pwa/share-intake"

type FileLaunchQueue = {
  setConsumer: (consumer: (params: { files: FileSystemFileHandle[] }) => void) => void
}

function supportsFileLaunches(value: object): value is { launchQueue: FileLaunchQueue } {
  return (
    "launchQueue" in value &&
    typeof value.launchQueue === "object" &&
    value.launchQueue !== null &&
    "setConsumer" in value.launchQueue &&
    typeof value.launchQueue.setConsumer === "function"
  )
}

class FileLaunchError extends Schema.TaggedError<
  FileLaunchError,
  { readonly brand: unique symbol }
>()("FileLaunchError", { cause: Schema.Unknown }) {}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => FileLaunchError.make({ cause }) })
}

/**
 * Stages images opened with the installed app and opens the composer with them. Any failure shows
 * one message. Each launch runs on its own.
 */
const receiveLaunchedFilesAtom = appRuntime.fn(
  Effect.fn("FileLaunchHandler.receive")(
    function* ({
      handles,
      openComposer,
    }: {
      readonly handles: readonly FileSystemFileHandle[]
      readonly openComposer: (shareId: string) => Promise<void>
    }) {
      if (handles.length === 0) return undefined
      if (handles.length > MAX_SHARED_FILES)
        return yield* FileLaunchError.make({ cause: "Open no more than 20 images at a time." })
      const files = yield* Effect.forEach(handles, (handle) => attempt(() => handle.getFile()), {
        concurrency: "unbounded",
      })
      const content = yield* Schema.decodeEffect(sharedContentSchema)(
        { files },
        { errors: "all" },
      ).pipe(Effect.mapError((cause) => FileLaunchError.make({ cause })))
      const shareId = yield* stageSharedContent(content).pipe(
        Effect.mapError((cause) => FileLaunchError.make({ cause })),
      )
      return yield* attempt(() => openComposer(shareId))
    },
    Effect.catchTag("FileLaunchError", () =>
      Effect.sync(() => {
        toast.error(
          "These files could not be opened. Choose up to 20 supported images, no more than 50 MB in total.",
        )
      }),
    ),
  ),
  { concurrent: true },
)

export function FileLaunchHandler() {
  const navigate = useNavigate()
  const receiveFiles = useAtomSet(receiveLaunchedFilesAtom)
  const receive = useEffectEvent((handles: FileSystemFileHandle[]) => {
    receiveFiles({
      handles,
      openComposer: (shareId) => navigate({ to: "/posts/new", search: { shareId } }),
    })
  })

  useEffect(() => {
    const scope = globalThis
    if (!supportsFileLaunches(scope)) return undefined
    scope.launchQueue.setConsumer((params) => {
      receive(params.files)
    })
    return () => {
      scope.launchQueue.setConsumer(() => undefined)
    }
  }, [])
  return null
}
