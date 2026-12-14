import { expect, test } from "bun:test"

import { localization } from "@better-auth-ui/core"
import { type AnyFormApi, FieldApi, FormApi } from "@tanstack/react-form"
import { Effect, Result } from "effect"

import { AuthCallError } from "@/lib/auth/auth-action-atom"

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
  return Effect.fail(AuthCallError.make({ cause: { status, statusText: "", error } }))
}

// AuthFormRoot submits through runAuthFormAction, which shows a failed submit as the form's error.
// The submit rejects with the original error, as useAuthPromiseAction does.
function submitAction(form: AnyFormApi, action: Effect.Effect<unknown, AuthCallError>) {
  return Effect.runPromise(
    runAuthFormAction(form, async () => {
      const result = await Effect.runPromise(
        Effect.result(action.pipe(showInvalidPasswordOnField(form, "password", localization))),
      )
      if (Result.isFailure(result)) throw result.failure.cause
    }),
  )
}

test("shows a rejected password on the password field instead of the form", async () => {
  const { form, field } = passwordForm()

  await submitAction(
    form,
    rejectWith(400, { code: "INVALID_PASSWORD", message: "Invalid password" }),
  )

  const errors: readonly unknown[] = field.state.meta.errors
  expect(errors).toEqual([{ message: "Invalid password" }])
  expect(form.state.errorMap.onServer).toBeUndefined()
})

test("leaves other errors to the form", async () => {
  const { form, field } = passwordForm()

  const submitted = await submitAction(
    form,
    rejectWith(429, { code: "TOO_MANY_REQUESTS", message: "Slow down" }),
  )

  expect(submitted).toBe(false)
  expect(field.state.meta.errors).toEqual([])
  const formError: unknown = form.state.errorMap.onServer
  expect(formError).toEqual({ message: "Slow down" })
})
