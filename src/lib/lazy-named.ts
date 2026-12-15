import { Effect } from "effect"
import { lazy, type ReactNode } from "react"

import { runEffectBoundary } from "@/lib/effect-boundary"

type Component<Props> = (props: Props) => ReactNode

/**
 * Loads a module and hands the component that `pick` selects to `React.lazy` as the default
 * export. Call the returned function early to preload the module.
 */
export function loadNamedComponent<Module, Props>(
  load: () => Promise<Module>,
  pick: (module: Module) => Component<Props>,
) {
  return () =>
    runEffectBoundary(
      Effect.promise(load).pipe(Effect.map((module) => ({ default: pick(module) }))),
    )
}

/** `React.lazy` for a component that a module exports by name. */
export function lazyNamed<Module, Props>(
  load: () => Promise<Module>,
  pick: (module: Module) => Component<Props>,
) {
  return lazy(loadNamedComponent(load, pick))
}
