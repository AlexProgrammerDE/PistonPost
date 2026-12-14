import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { useEffect, useEffectEvent, useRef, useState } from "react"

import { initialDraftAtom, removeDraftAtom, saveDraftAtom } from "@/lib/composer-draft-atoms"
import type { DraftValues } from "@/lib/pwa/local-draft"

type DraftForm = {
  state: { values: DraftValues }
  store: { subscribe: (callback: () => void) => { unsubscribe: () => void } }
}

export function useComposerDraft(userId: string | null, form: DraftForm) {
  // The browser's draft is read once after hydration. Autosaves must not become recovery prompts.
  const initial = useAtomValue(initialDraftAtom(userId))
  const loading = AsyncResult.isInitial(initial)
  const [resolved, setResolved] = useState(false)
  const recovery = !resolved && AsyncResult.isSuccess(initial) ? initial.value : null
  const [unavailable, setUnavailable] = useState(false)
  const posted = useRef(false)
  const saveDraft = useAtomSet(saveDraftAtom)
  const removeDraft = useAtomSet(removeDraftAtom)
  const markUnavailable = () => {
    setUnavailable(true)
  }
  const readValues = useEffectEvent(() =>
    loading || recovery || posted.current ? undefined : form.state.values,
  )
  const save = useEffectEvent((wait: boolean) => {
    if (!userId) return
    saveDraft({ userId, read: readValues, wait, onUnavailable: markUnavailable })
  })

  useEffect(() => {
    if (!userId) return undefined
    posted.current = false
    const subscription = form.store.subscribe(() => {
      save(true)
    })
    const flush = () => {
      save(false)
    }
    const hide = () => {
      if (document.visibilityState === "hidden") flush()
    }
    window.addEventListener("pagehide", flush)
    document.addEventListener("visibilitychange", hide)
    return () => {
      flush()
      subscription.unsubscribe()
      window.removeEventListener("pagehide", flush)
      document.removeEventListener("visibilitychange", hide)
    }
  }, [form, userId])

  function resume() {
    setResolved(true)
    if (userId) {
      saveDraft({
        userId,
        read: () => form.state.values,
        wait: false,
        onUnavailable: markUnavailable,
      })
    }
  }

  function clearAfterPosting() {
    posted.current = true
    if (userId) removeDraft({ userId, onUnavailable: markUnavailable })
  }

  return {
    recovery,
    unavailable: unavailable || AsyncResult.isFailure(initial),
    resume,
    clearAfterPosting,
  }
}
