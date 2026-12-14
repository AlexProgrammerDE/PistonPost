"use client"

import { useAtomSet } from "@effect/atom-react"
import { Effect } from "effect"
import { Atom } from "effect/reactivity"
import { useCallback, useEffect, useId, useState } from "react"

import { appRuntime } from "@/lib/atom-runtime"

/** Seconds a resend button stays disabled to keep users off the rate limit. */
export const RESEND_COOLDOWN_SECONDS = 60

const resendCooldownTickAtom = Atom.family((_instance: string) =>
  appRuntime.fn(
    Effect.fn("Auth.resendCooldownTick")(function* (onTick: () => void) {
      yield* Effect.sleep("1 second")
      onTick()
    }),
  ),
)

/**
 * Countdown state for "resend code" buttons.
 *
 * @param initialSeconds - Seconds to start at. Pass `0` when nothing has been
 *   sent yet, or the cooldown length when the flow arrives right after a send.
 */
export function useResendCooldown(initialSeconds = 0) {
  const instance = useId()
  const [cooldown, setCooldown] = useState(initialSeconds)
  const waitForTick = useAtomSet(resendCooldownTickAtom(instance))

  useEffect(() => {
    if (cooldown <= 0) return undefined

    waitForTick(() => {
      setCooldown((current) => (current > 0 ? current - 1 : 0))
    })
    return () => {
      waitForTick(Atom.Interrupt)
    }
  }, [cooldown, waitForTick])

  // Stable so callers can start the cooldown from an effect without
  // re-running it on every render.
  const startCooldown = useCallback((seconds = RESEND_COOLDOWN_SECONDS) => setCooldown(seconds), [])

  return {
    cooldown,
    isCoolingDown: cooldown > 0,
    startCooldown,
  }
}
