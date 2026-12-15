import { Effect } from "effect"

import { appRuntime } from "@/lib/atom-runtime"

/**
 * Submits a TanStack Form, then moves focus to the first invalid field so its error is visible.
 * The form's own `onSubmit` does the work.
 */
export const submitFormAtom = appRuntime.fn(
  Effect.fn("Form.submit")(function* ({
    submit,
    isValid,
    focusFirstInvalidField,
  }: {
    readonly submit: () => Promise<void>
    readonly isValid: () => boolean
    readonly focusFirstInvalidField: () => void
  }) {
    yield* Effect.promise(submit)
    if (isValid()) return
    requestAnimationFrame(focusFirstInvalidField)
  }),
)
