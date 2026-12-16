"use client"

import { useAtomSet } from "@effect/atom-react"
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile"
import { Effect } from "effect"
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, type Ref } from "react"

import { runEffectBoundary } from "@/lib/effect-boundary"
import { isTurnstileTestSiteKey, TURNSTILE_TEST_TOKEN, type TurnstileAction } from "@/lib/turnstile"
import { challengeError, runChallengeAtom } from "@/lib/turnstile-challenge-atom"

export type TurnstileChallengeHandle = {
  readonly execute: () => Promise<string>
  readonly reset: () => void
}

type TurnstileChallengeProps = {
  readonly action: TurnstileAction
  readonly ref?: Ref<TurnstileChallengeHandle>
  readonly siteKey: string
}

export function TurnstileChallenge({ action, ref, siteKey }: TurnstileChallengeProps) {
  const turnstile = useRef<TurnstileInstance>(null)
  const rejectPending = useRef<(() => void) | null>(null)
  const runChallenge = useAtomSet(runChallengeAtom(action), { mode: "promise" })
  const testSiteKey = isTurnstileTestSiteKey(siteKey)
  const options = useMemo(
    () => ({
      action,
      appearance: "interaction-only" as const,
      execution: "execute" as const,
      refreshExpired: "never" as const,
      refreshTimeout: "auto" as const,
      responseField: false,
      theme: "auto" as const,
    }),
    [action],
  )

  const failPendingChallenge = useCallback(() => {
    rejectPending.current?.()
    rejectPending.current = null
  }, [])

  useEffect(
    () => () => {
      failPendingChallenge()
    },
    [failPendingChallenge],
  )

  useImperativeHandle(
    ref,
    () => ({
      execute: () => {
        if (testSiteKey) return Promise.resolve(TURNSTILE_TEST_TOKEN)
        // A second run would replace this one, so it fails while one is pending.
        if (rejectPending.current) return challengeError().pipe(Effect.fail, runEffectBoundary)
        return runChallenge({ widget: turnstile, pending: rejectPending })
      },
      reset: () => {
        failPendingChallenge()
        turnstile.current?.reset()
      },
    }),
    [failPendingChallenge, runChallenge, testSiteKey],
  )

  if (testSiteKey) return null

  return (
    <Turnstile
      ref={turnstile}
      siteKey={siteKey}
      aria-label="Human verification"
      options={options}
      onError={failPendingChallenge}
      onExpire={failPendingChallenge}
      onTimeout={failPendingChallenge}
      onUnsupported={failPendingChallenge}
    />
  )
}
