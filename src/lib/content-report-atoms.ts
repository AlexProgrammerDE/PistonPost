import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"
import type { ContentReportReason, ContentReportTarget } from "@/lib/content-report"
import { HUMAN_VERIFICATION_ERROR_MESSAGE } from "@/lib/turnstile"
import { createContentReport } from "@/server/reports"

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
class ContentReportError extends Schema.TaggedError<
  ContentReportError,
  { readonly brand: unique symbol }
>()("ContentReportError", { message: Schema.String }) {}

function reportFailure(cause: unknown) {
  return ContentReportError.make({
    message:
      cause instanceof Error && cause.message ? cause.message : "The report could not be sent.",
  })
}

/** Verifies a report with Turnstile and sends it. The dialog's mutation owns the pending state. */
export const submitContentReportAtom = appRuntime
  .fn(
    Effect.fn("ContentReport.submit")(function* ({
      target,
      reason,
      details,
      solveChallenge,
    }: {
      readonly target: ContentReportTarget
      readonly reason: ContentReportReason
      readonly details: string
      readonly solveChallenge: () => Promise<string> | undefined
    }) {
      const turnstileToken = yield* Effect.tryPromise({
        try: () => Promise.resolve(solveChallenge()),
        catch: reportFailure,
      })
      if (!turnstileToken) {
        return yield* ContentReportError.make({ message: HUMAN_VERIFICATION_ERROR_MESSAGE })
      }
      return yield* Effect.tryPromise({
        try: () => createContentReport({ data: { target, reason, details, turnstileToken } }),
        catch: reportFailure,
      })
    }),
  )
  .pipe(Atom.keepAlive)
