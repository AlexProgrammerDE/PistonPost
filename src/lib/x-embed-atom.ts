import { Cause, Effect } from "effect"

import { appRuntime } from "@/lib/atom-runtime"

import { appendNode } from "./append-node"

type XWidgets = {
  readonly load: (element?: HTMLElement) => unknown
}

type XWindow = typeof globalThis & {
  readonly twttr?: { readonly widgets?: XWidgets }
}

/** How long an embed waits for the X script before it shows the plain link. */
const scriptTimeout = "10 seconds"

function xWidgets() {
  return (globalThis as XWindow).twttr?.widgets
}

function unavailable(message: string) {
  return new Cause.UnknownError(undefined, message)
}

/**
 * Adds the X script to the page. The script records its own state, so an embed that mounts after
 * the others unmounted still knows whether the script loaded. A script that fails is removed, so
 * the next embed adds it again.
 */
function addXScript() {
  const script = document.createElement("script")
  script.async = true
  script.src = "https://platform.x.com/widgets.js"
  script.dataset["pistonpostX"] = "loading"
  script.addEventListener(
    "load",
    () => {
      script.dataset["pistonpostX"] = "loaded"
    },
    { once: true },
  )
  script.addEventListener(
    "error",
    () => {
      script.remove()
    },
    { once: true },
  )
  appendNode(document.head, script)
  return script
}

/**
 * Gives the X widgets API once the shared script is ready. It fails when the script fails, and
 * when the script loaded but did not set up `twttr.widgets`.
 */
const xWidgetsReady = Effect.callback<XWidgets, Cause.UnknownError>((resume) => {
  const ready = xWidgets()
  if (ready) {
    resume(Effect.succeed(ready))
    return undefined
  }
  const existing = document.querySelector<HTMLScriptElement>("script[data-pistonpost-x]")
  if (existing?.dataset["pistonpostX"] === "loaded") {
    resume(Effect.fail(unavailable("The X embed script did not set up its widgets.")))
    return undefined
  }
  const script = existing ?? addXScript()
  const handleLoad = () => {
    const widgets = xWidgets()
    resume(
      widgets
        ? Effect.succeed(widgets)
        : Effect.fail(unavailable("The X embed script did not set up its widgets.")),
    )
  }
  const handleError = () => {
    resume(Effect.fail(unavailable("The X embed script could not be loaded.")))
  }
  script.addEventListener("load", handleLoad, { once: true })
  script.addEventListener("error", handleError, { once: true })
  return Effect.sync(() => {
    script.removeEventListener("load", handleLoad)
    script.removeEventListener("error", handleError)
  })
})

/**
 * Renders the X post in the container once the script is ready. Embeds share one script element
 * and load side by side. `onFailure` runs when the script fails, loads without its widgets, takes
 * too long, or cannot render the post. An unmounted atom stops waiting and removes its listeners.
 */
export const xEmbedAtom = appRuntime.fn(
  ({ container, onFailure }: { readonly container: HTMLElement; readonly onFailure: () => void }) =>
    xWidgetsReady.pipe(
      Effect.timeoutOrElse({
        duration: scriptTimeout,
        orElse: () => Effect.fail(unavailable("The X embed script took too long to load.")),
      }),
      Effect.flatMap((widgets) =>
        Effect.try({
          try: () => widgets.load(container),
          catch: (cause) => new Cause.UnknownError(cause, "The X embed could not be rendered."),
        }),
      ),
      Effect.catch(() => Effect.sync(onFailure)),
    ),
  { concurrent: true },
)
