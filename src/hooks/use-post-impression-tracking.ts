import { useAtomSet } from "@effect/atom-react"
import { Atom } from "effect/reactivity"
import { useEffect, useId, useRef } from "react"

import type { PostViewSurface } from "@/domain/post-view"
import { postImpressionTrackingAtom } from "@/lib/post-impression-atoms"

export function usePostImpressionTracking({
  postIdentity,
  surface,
}: {
  readonly postIdentity: string
  readonly surface: PostViewSurface
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const lastViewedAtBySurfaceRef = useRef(new Map<PostViewSurface, Map<string, number>>())
  const instance = useId()
  const track = useAtomSet(postImpressionTrackingAtom(instance))

  useEffect(() => {
    const root = rootRef.current
    if (
      !root ||
      root.dataset["postIdentity"] !== postIdentity ||
      typeof IntersectionObserver === "undefined"
    ) {
      return undefined
    }

    const lastViewedAt = lastViewedAtBySurfaceRef.current.get(surface) ?? new Map<string, number>()
    lastViewedAtBySurfaceRef.current.set(surface, lastViewedAt)
    track({ root, surface, lastViewedAt })
    return () => {
      track(Atom.Interrupt)
    }
  }, [postIdentity, surface, track])

  return rootRef
}
