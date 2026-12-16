import { describe, expect } from "bun:test"

import { FormApi } from "@tanstack/react-form"
import { MutationObserver, QueryClient } from "@tanstack/react-query"
import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"
import { rejection } from "@/tests/rejection"
import { failedRequest } from "@/tests/run-test-effect"

import { submitMutation } from "./mutation-submit"

function failingSave() {
  const errors: unknown[] = []
  const mutation = new MutationObserver(new QueryClient(), {
    mutationFn: (_value: { subject: string }) => failedRequest(new Error("save failed")),
    onError: (error) => {
      errors.push(error)
    },
  })
  return { errors, mutation }
}

describe("submitMutation", () => {
  effectTest("settles a form submit when the mutation fails and keeps the values", () =>
    Effect.gen(function* () {
      const { errors, mutation } = failingSave()
      const form = new FormApi({
        defaultValues: { subject: "Release notes" },
        onSubmit: ({ value }) => submitMutation((input) => mutation.mutate(input), value),
      })
      form.mount()

      yield* Effect.promise(() => form.handleSubmit())

      expect(errors).toHaveLength(1)
      expect(form.state.values).toEqual({ subject: "Release notes" })
      expect(form.state.isSubmitting).toBe(false)
    }),
  )

  effectTest("returns after a successful mutation", () =>
    Effect.gen(function* () {
      const saved: string[] = []
      const mutation = new MutationObserver(new QueryClient(), {
        mutationFn: (value: { subject: string }) => {
          saved.push(value.subject)
          return Promise.resolve(value)
        },
      })
      const form = new FormApi({
        defaultValues: { subject: "Release notes" },
        onSubmit: ({ value }) => submitMutation((input) => mutation.mutate(input), value),
      })
      form.mount()

      yield* Effect.promise(() => form.handleSubmit())

      expect(saved).toEqual(["Release notes"])
      expect(form.state.isSubmitSuccessful).toBe(true)
    }),
  )

  effectTest("a raw mutation submit rejects the handleSubmit promise", () =>
    Effect.gen(function* () {
      const { errors, mutation } = failingSave()
      const form = new FormApi({
        defaultValues: { subject: "Release notes" },
        onSubmit: ({ value }) => mutation.mutate(value),
      })
      form.mount()

      const failure = yield* rejection(form.handleSubmit())
      expect(failure).toBeInstanceOf(Error)
      expect(errors).toHaveLength(1)
    }),
  )
})
