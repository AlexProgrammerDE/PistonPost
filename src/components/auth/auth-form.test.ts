import { expect } from "bun:test"

import { localization } from "@better-auth-ui/core"
import { type AnyFormApi, FieldApi, FormApi } from "@tanstack/react-form"
import { Effect } from "effect"

import { AuthCallError } from "@/lib/auth/auth-action-atom"
import { effectTest } from "@/tests/effect-test"
import { runTestPromise } from "@/tests/run-test-effect"

import { runAuthFormAction, showInvalidPasswordOnField } from "./auth-form"

function passwordForm() {
  // A submit meta type, as useAuthForm forms have, keeps the form assignable to AnyFormApi.
  const form = new FormApi({ defaultValues: { password: "" }, onSubmitMeta: {} })
  form.mount()
  const field = new FieldApi({ form, name: "password" })
  field.mount()
  return { form, field }
}

// The shape of the BetterFetchError that a Better Auth client call rejects with.
function rejectWith(status: number, error: { readonly code: string; readonly message: string }) {
  const cause = Object.assign(new Error(error.message), { status, statusText: "", error })
  return Effect.fail(AuthCallError.make({ cause }))
}

// AuthFormRoot submits through runAuthFormAction, which shows a failed submit as the form's error.
// The submit rejects with the original error, as useAuthPromiseAction does.
function submitAction(form: AnyFormApi, action: Effect.Effect<unknown, AuthCallError>) {
  return runAuthFormAction(form, () =>
    action.pipe(
      showInvalidPasswordOnField(form, "password", localization),
      Effect.mapError(({ cause }) => cause),
      Effect.orDie,
      runTestPromise,
    ),
  )
}

effectTest("shows a rejected password on the password field instead of the form", () =>
  Effect.gen(function* () {
    const { form, field } = passwordForm()

    yield* submitAction(
      form,
      rejectWith(400, { code: "INVALID_PASSWORD", message: "Invalid password" }),
    )

    const errors: readonly unknown[] = field.state.meta.errors
    expect(errors).toEqual([{ message: "Invalid password" }])
    expect(form.state.errorMap.onServer).toBeUndefined()
  }),
)

effectTest("leaves other errors to the form", () =>
  Effect.gen(function* () {
    const { form, field } = passwordForm()

    const submitted = yield* submitAction(
      form,
      rejectWith(429, { code: "TOO_MANY_REQUESTS", message: "Slow down" }),
    )

    expect(submitted).toBe(false)
    expect(field.state.meta.errors).toEqual([])
    const formError: unknown = form.state.errorMap.onServer
    expect(formError).toEqual({ message: "Slow down" })
  }),
)
