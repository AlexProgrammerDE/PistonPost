import type { AnyFieldApi, AnyFormApi } from "@tanstack/react-form"

/** Shows server validation messages on the named fields and clears the others. */
export function setServerFieldErrors(form: AnyFormApi, fields: Readonly<Record<string, string>>) {
  form.setErrorMap({ onServer: { fields } })
}

/** Clears a field's server validation message, for a form `onChange` listener. */
export function clearServerFieldError({ fieldApi }: { readonly fieldApi: AnyFieldApi }) {
  if (fieldApi.state.meta.errorMap.onServer === undefined) return
  fieldApi.setMeta((meta) => ({ ...meta, errorMap: { ...meta.errorMap, onServer: undefined } }))
}
