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
    focusFirstInvalidField: focusInvalid,
  }: {
    readonly submit: () => Promise<void>
    readonly isValid: () => boolean
    readonly focusFirstInvalidField: () => void
  }) {
    yield* Effect.promise(submit)
    if (isValid()) return
    requestAnimationFrame(focusInvalid)
  }),
)

/** A lazy editor may still be loading or showing Preview. Its group can accept focus first. */
export function focusFirstInvalidField(form: HTMLFormElement) {
  const field = form.querySelector<HTMLElement>('[data-slot="field"][data-invalid="true"]')
  if (!field) return
  const control = field.querySelector<HTMLLabelElement>("label[for]")?.control
  if (control?.checkVisibility()) control.focus()
  else field.focus()
}
