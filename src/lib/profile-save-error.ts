import { ServerFunctionClientError, userFacingServerMessage } from "@/lib/server-function-error"

const profileSaveFallbackMessage =
  "Your profile could not be saved. Check the fields and try again."

export function profileSaveErrorMessage(error: unknown) {
  return userFacingServerMessage(error) ?? profileSaveFallbackMessage
}

export type ProfileSaveErrors = {
  /** The message for the whole form, or null when every problem belongs to a field. */
  readonly form: string | null
  /** The first validation message for each named field. */
  readonly fields: Readonly<Record<string, string>>
}

/**
 * Splits a failed profile save into field messages and a form message. Validation issues for the
 * named fields go on those fields. The form message stays for any other failure or issue.
 */
export function profileSaveErrors(
  error: unknown,
  fieldNames: readonly string[],
): ProfileSaveErrors {
  if (!(error instanceof ServerFunctionClientError) || error.details.code !== "INVALID_INPUT") {
    return { form: profileSaveErrorMessage(error), fields: {} }
  }
  const fields: Record<string, string> = {}
  let unmatched = error.details.issues.length === 0
  for (const issue of error.details.issues) {
    if (!fieldNames.includes(issue.path)) unmatched = true
    else fields[issue.path] ??= issue.message
  }
  return { form: unmatched ? profileSaveErrorMessage(error) : null, fields }
}
