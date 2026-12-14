import { expect, test } from "bun:test"

import { type AnyFieldApi, FieldApi, FormApi } from "@tanstack/react-form"

import { clearServerFieldError, setServerFieldErrors } from "./server-field-errors"

function errors(field: AnyFieldApi): readonly unknown[] {
  return field.state.meta.errors
}

test("shows a server message on its field until that field changes", () => {
  const form = new FormApi({
    defaultValues: { username: "taken", website: "" },
    listeners: { onChange: clearServerFieldError },
    onSubmitMeta: {},
  })
  form.mount()
  const username = new FieldApi({ form, name: "username" })
  const website = new FieldApi({ form, name: "website" })
  username.mount()
  website.mount()
  setServerFieldErrors(form, { username: "Use letters", website: "Use an http or https link" })
  expect(errors(username)).toEqual(["Use letters"])
  expect(errors(website)).toEqual(["Use an http or https link"])

  username.handleChange("free")
  expect(errors(username)).toEqual([])
  expect(errors(website)).toEqual(["Use an http or https link"])

  setServerFieldErrors(form, {})
  expect(errors(website)).toEqual([])
})
