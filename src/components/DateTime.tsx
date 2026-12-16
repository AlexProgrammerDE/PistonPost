"use client"

import { useAtomValue } from "@effect/atom-react"
import { DateTime as EffectDateTime, Option } from "effect"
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
  const now = AsyncResult.isSuccess(clock) ? EffectDateTime.make(clock.value) : Option.none()
  const exact = formatAbsoluteDateTime(value, Option.isNone(now) ? "UTC" : undefined)
  const label =
    presentation === "relative" && Option.isSome(now)
      ? formatRelativeDateTime(value, EffectDateTime.toDateUtc(now.value))
      : formatAbsoluteDate(value, Option.isNone(now) ? "UTC" : undefined)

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
