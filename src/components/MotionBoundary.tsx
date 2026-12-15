"use client"

import { Effect } from "effect"
import { LazyMotion, MotionConfig } from "motion/react"
import type { PropsWithChildren } from "react"

import { runEffectBoundary } from "@/lib/effect-boundary"

const loadMotionFeatures = () =>
  runEffectBoundary(
    Effect.promise(() => import("@/lib/motion-features")).pipe(
      Effect.map((module) => module.default),
    ),
  )

export function MotionBoundary({ children }: PropsWithChildren) {
  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  )
}
