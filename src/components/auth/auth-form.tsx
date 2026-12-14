"use client"

import {
  type AdditionalField as AdditionalFieldConfig,
  type AdditionalFieldFormValue,
  DEFAULT_ADDITIONAL_FIELD_VALIDATION_DEBOUNCE_MS,
  getAuthErrorCode,
  getAuthErrorMessage,
  getFormFieldErrors,
  type Localization,
  normalizeAuthFormServerError,
  validateAdditionalFieldRequired,
  validateAdditionalFieldValue,
} from "@better-auth-ui/core"
import { useAtomSet } from "@effect/atom-react"
import { type AnyFormApi, createFormHook, createFormHookContexts } from "@tanstack/react-form"
import { Effect } from "effect"
import { type ComponentProps, type FormEvent, type ReactNode, useRef } from "react"

import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { authActionAtom, authCall, type AuthCallError } from "@/lib/auth/auth-action-atom"

import { AdditionalField, type AdditionalFieldProps } from "./additional-field"

const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts()

const DEFAULT_AUTH_FORM_SERVER_ERROR = "Unable to submit this form. Try again."

export function focusFirstInvalidAuthFormControl(form: HTMLFormElement) {
  requestAnimationFrame(() => {
    form
      .querySelector<HTMLElement>('[aria-invalid="true"]:not([disabled]), :invalid:not([disabled])')
      ?.focus()
  })
}

function AuthFormFieldError({ id }: { id?: string }) {
  const field = useFieldContext<unknown>()
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid

  if (!isInvalid) return null

  const errors = getFormFieldErrors(field.state.meta.errors)

  return errors.length > 0 ? <FieldError id={id} errors={errors} /> : null
}

function AuthFormServerError() {
  const form = useFormContext()

  return (
    <form.Subscribe selector={(state) => state.errorMap.onServer}>
      {(error) => {
        const formError = error && typeof error === "object" && "form" in error ? error.form : error
        const errors = getFormFieldErrors(formError ? [formError] : [])
        return errors.length > 0 ? <FieldError errors={errors} /> : null
      }}
    </form.Subscribe>
  )
}

export function setAuthFormServerError(form: AnyFormApi, error: unknown, fallbackMessage: string) {
  const normalized = normalizeAuthFormServerError(error, fallbackMessage)
  form.setErrorMap({
    onServer: {
      fields: normalized.fields ?? {},
      form: normalized.form,
    },
  })
}

export function clearAuthFormServerError(form: AnyFormApi) {
  form.setErrorMap({ onServer: { fields: {} } })
}

export function clearAuthFormFieldServerError(form: AnyFormApi, fieldName: string) {
  form.setErrorMap({ onServer: undefined })
  if (!fieldName) return

  const fieldMeta = form.getFieldMeta(fieldName as never)
  if (!fieldMeta?.errorMap.onServer) return

  form.setFieldMeta(fieldName as never, (current = fieldMeta) => ({
    ...current,
    errorMap: { ...current.errorMap, onServer: undefined },
    errorSourceMap: { ...current.errorSourceMap, onServer: undefined },
  }))
}

/**
 * Shows a rejected password against the form's password field and settles the action. Other errors
 * still fail it, so the form shows them as its server error. A failure here would replace the field
 * error with that form error.
 */
export function showInvalidPasswordOnField(
  form: AnyFormApi,
  fieldName: string,
  localization: Localization,
) {
  return <A, R>(action: Effect.Effect<A, AuthCallError, R>) =>
    action.pipe(
      Effect.asVoid,
      Effect.catchIf(
        ({ cause }) => getAuthErrorCode(cause) === "INVALID_PASSWORD",
        ({ cause }) =>
          Effect.sync(() => {
            const message = getAuthErrorMessage(cause, localization) ?? localization.errors.generic
            form.setErrorMap({ onServer: { fields: { [fieldName]: { message } } } })
          }),
      ),
    )
}

/**
 * Runs an auth call for a form. It succeeds with `true` once the call settles, or with `false` after
 * it shows the call's error on the form, unless the form already shows a server error.
 */
export function runAuthFormAction(
  form: AnyFormApi,
  action: () => Promise<unknown>,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR,
) {
  return Effect.sync(() => {
    clearAuthFormServerError(form)
  }).pipe(
    Effect.andThen(authCall(action)),
    Effect.as(true),
    Effect.catchTag("AuthCallError", ({ cause }) =>
      Effect.sync(() => {
        if (!form.state.errorMap.onServer) {
          setAuthFormServerError(form, cause, serverErrorMessage)
        }
        return false
      }),
    ),
  )
}

/** Submits the form. It succeeds with whether the form is valid, or `false` when the submit failed. */
export function submitAuthForm(
  form: AnyFormApi,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR,
) {
  return runAuthFormAction(form, () => form.handleSubmit(), serverErrorMessage).pipe(
    Effect.map((submitted) => submitted && form.state.isValid),
  )
}

type AuthFormRootProps = Omit<ComponentProps<"form">, "onSubmit"> & {
  onBeforeSubmit?: () => void
  serverErrorMessage?: string
}

function AuthFormRoot({
  children,
  onBeforeSubmit,
  onInput,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR,
  ...props
}: AuthFormRootProps) {
  const form = useFormContext()
  const submittingRef = useRef(false)
  const runAuthAction = useAtomSet(authActionAtom)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingRef.current || form.state.isSubmitting) return

    const formElement = event.currentTarget
    onBeforeSubmit?.()
    submittingRef.current = true
    runAuthAction(
      submitAuthForm(form, serverErrorMessage).pipe(
        Effect.tap((isValid) =>
          Effect.sync(() => {
            if (!isValid) focusFirstInvalidAuthFormControl(formElement)
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            submittingRef.current = false
          }),
        ),
      ),
    )
  }

  return (
    <form
      {...props}
      onInvalid={(event) => focusFirstInvalidAuthFormControl(event.currentTarget)}
      onInput={(event) => {
        const target = event.target
        const fieldName =
          target instanceof HTMLInputElement ||
          target instanceof HTMLSelectElement ||
          target instanceof HTMLTextAreaElement
            ? target.name
            : ""
        clearAuthFormFieldServerError(form, fieldName)
        onInput?.(event)
      }}
      onSubmit={submit}
    >
      {children}
    </form>
  )
}

type AuthFormTextFieldProps = Omit<
  ComponentProps<typeof Input>,
  "name" | "onBlur" | "onChange" | "value"
> & {
  description?: ReactNode
  label: ReactNode
}

function AuthFormTextField({ description, id, label, ...props }: AuthFormTextFieldProps) {
  const field = useFieldContext<string>()
  const form = useFormContext()
  const isInvalid = isAuthFormFieldInvalid(field.state.meta)
  const inputId = id ?? field.name

  return (
    <Field data-invalid={isInvalid}>
      <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
      <Input
        {...props}
        aria-busy={field.state.meta.isValidating || undefined}
        aria-invalid={isInvalid}
        id={inputId}
        name={field.name}
        onBlur={field.handleBlur}
        onChange={(event) => {
          clearAuthFormFieldServerError(form, field.name)
          field.handleChange(event.target.value)
        }}
        value={field.state.value}
      />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <AuthFormFieldError />
    </Field>
  )
}

function AuthFormSubmitButton({
  children,
  disabled,
  isPending,
  ...props
}: ComponentProps<typeof Button> & { isPending?: boolean }) {
  const form = useFormContext()

  return (
    <form.Subscribe selector={(state) => [state.isSubmitting, state.isValidating] as const}>
      {([isSubmitting, isValidating]) => (
        <Button
          {...props}
          aria-busy={isPending || isSubmitting || undefined}
          aria-disabled={disabled || isPending || isSubmitting || isValidating || undefined}
          disabled={disabled || isPending || isSubmitting || isValidating}
          type="submit"
        >
          {isPending || isSubmitting ? <Spinner data-icon="inline-start" /> : null}
          {children}
        </Button>
      )}
    </form.Subscribe>
  )
}

type AuthFormAdditionalFieldProps = Omit<
  AdditionalFieldProps,
  "errors" | "isInvalid" | "name" | "onBlur" | "onChange" | "value"
>

function AuthFormAdditionalField(props: AuthFormAdditionalFieldProps) {
  const field = useFieldContext<AdditionalFieldFormValue>()
  const form = useFormContext()
  const isInvalid = isAuthFormFieldInvalid(field.state.meta)

  return (
    <AdditionalField
      {...props}
      errors={isInvalid ? getFormFieldErrors(field.state.meta.errors) : undefined}
      isInvalid={isInvalid}
      name={field.name}
      onBlur={field.handleBlur}
      onChange={(value) => {
        clearAuthFormFieldServerError(form, field.name)
        field.handleChange(value)
      }}
      value={field.state.value}
    />
  )
}

export const {
  useAppForm: useAuthForm,
  withFieldGroup: withAuthFieldGroup,
  withForm: withAuthForm,
} = createFormHook({
  fieldComponents: {
    AuthFormAdditionalField,
    AuthFormFieldError,
    AuthFormTextField,
  },
  fieldContext,
  formComponents: {
    AuthFormRoot,
    AuthFormServerError,
    AuthFormSubmitButton,
  },
  formContext,
})

export function isAuthFormFieldInvalid({
  isTouched,
  isValid,
}: {
  isTouched: boolean
  isValid: boolean
}) {
  return isTouched && !isValid
}

export function getAuthAdditionalFieldValidators(
  field: AdditionalFieldConfig,
  requiredMessage: string,
) {
  return {
    onChange: ({ value }: { value: AdditionalFieldFormValue }) =>
      validateAdditionalFieldRequired(field, value, requiredMessage),
    onChangeAsync: field.validate
      ? ({ value }: { value: AdditionalFieldFormValue }) =>
          validateAdditionalFieldValue(field, value)
      : undefined,
    onChangeAsyncDebounceMs: field.validate
      ? (field.validateDebounceMs ?? DEFAULT_ADDITIONAL_FIELD_VALIDATION_DEBOUNCE_MS)
      : undefined,
  }
}
