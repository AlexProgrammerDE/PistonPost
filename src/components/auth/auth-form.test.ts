import { expect, test } from "bun:test"

import { localization } from "@better-auth-ui/core"
import { FieldApi, FormApi } from "@tanstack/react-form"
import { Effect, Exit } from "effect"

import { AuthCallError } from "@/lib/auth/auth-action-atom"

import { showInvalidPasswordOnField } from "./auth-form"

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

test("shows a rejected password on the password field and keeps the failure", async () => {
  const { form, field } = passwordForm()

  const exit = await Effect.runPromiseExit(
    rejectWith(400, { code: "INVALID_PASSWORD", message: "Invalid password" }).pipe(
      showInvalidPasswordOnField(form, "password", localization),
    ),
  )

  expect(Exit.isFailure(exit)).toBe(true)
  const errors: readonly unknown[] = field.state.meta.errors
  expect(errors).toEqual([{ message: "Invalid password" }])
  expect(form.state.errorMap.onServer).toBeUndefined()
})

test("leaves other errors to the form", async () => {
  const { form, field } = passwordForm()

  await Effect.runPromiseExit(
    rejectWith(429, { code: "TOO_MANY_REQUESTS", message: "Slow down" }).pipe(
      showInvalidPasswordOnField(form, "password", localization),
    ),
  )

  expect(field.state.meta.errors).toEqual([])
})
