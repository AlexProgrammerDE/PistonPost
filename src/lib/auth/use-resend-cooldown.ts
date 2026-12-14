"use client"

import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { Stream } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useCallback, useId } from "react"

/** Seconds a resend button stays disabled to keep users off the rate limit. */
export const RESEND_COOLDOWN_SECONDS = 60

/** Counts down from `seconds` to zero, one step per second. */
function countdown(seconds: number) {
  return Stream.tick("1 second").pipe(
    Stream.zipWithIndex,
    Stream.map(([, elapsed]) => seconds - elapsed),
    Stream.take(Math.max(0, seconds) + 1),
  )
}

/**
 * One cooldown per hook instance. Writing a number starts a new countdown and stops the last one.
 * The atom ends its countdown when its component unmounts.
 */
export const resendCooldownAtom = Atom.family((_instance: string) =>
  Atom.fn((seconds: number) => countdown(seconds)),
)

/**
 * Countdown state for "resend code" buttons.
 *
 * @param initialSeconds - Seconds to show until the first `startCooldown` call. Pass `0` when
 *   nothing has been sent yet.
 */
export function useResendCooldown(initialSeconds = 0) {
  const atom = resendCooldownAtom(useId())
  const result = useAtomValue(atom)
  const setCooldown = useAtomSet(atom)
  const cooldown = AsyncResult.getOrElse(result, () => initialSeconds)

  // Stable so callers can start the cooldown from an effect without
  // re-running it on every render.
  const startCooldown = useCallback(
    (seconds = RESEND_COOLDOWN_SECONDS) => {
      setCooldown(seconds)
    },
    [setCooldown],
  )

  return {
    cooldown,
    isCoolingDown: cooldown > 0,
    startCooldown,
  }
}
