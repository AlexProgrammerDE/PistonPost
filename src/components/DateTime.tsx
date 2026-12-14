"use client"

import { useAtomValue } from "@effect/atom-react"
import { DateTime as EffectDateTime } from "effect"
import { AsyncResult } from "effect/reactivity"

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { nowAtom } from "@/lib/clock-atom"
import {
  formatAbsoluteDate,
  formatAbsoluteDateTime,
  formatRelativeDateTime,
} from "@/lib/date-time-format"
import { cn } from "@/lib/utils"

type DateTimePresentation = "absolute" | "relative"

export function DateTime({
  value,
  presentation = "relative",
  className,
}: {
  readonly value: Date
  readonly presentation?: DateTimePresentation
  readonly className?: string
}) {
  const clock = useAtomValue(nowAtom)
  const now = AsyncResult.isSuccess(clock) ? clock.value : null
  const exact = formatAbsoluteDateTime(value, now === null ? "UTC" : undefined)
  const label =
    presentation === "relative" && now !== null
      ? formatRelativeDateTime(value, EffectDateTime.toDateUtc(EffectDateTime.makeUnsafe(now)))
      : formatAbsoluteDate(value, now === null ? "UTC" : undefined)

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={value.toISOString()}
            aria-label={`${label}. ${exact}`}
            className={cn("cursor-help", className)}
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipContent>{exact}</TooltipContent>
    </Tooltip>
  )
}
