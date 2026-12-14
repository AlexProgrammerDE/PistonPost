"use client"

import {
  disableTwoFactorOptions,
  type TwoFactorAuthClient,
} from "@better-auth-ui/core/plugins/two-factor"
import { useAuth, useAuthPlugin } from "@better-auth-ui/react"
import { useMutation } from "@tanstack/react-query"
import { ShieldAlert } from "lucide-react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { authCall, useAuthPromiseAction } from "@/lib/auth/auth-action-atom"
import { twoFactorPlugin } from "@/lib/auth/two-factor-plugin"
import { useTwoFactorPasswordRequirement } from "@/lib/auth/use-two-factor-password"

import { isAuthFormFieldInvalid, showInvalidPasswordOnField, useAuthForm } from "../auth-form"

export type DisableTwoFactorDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Confirm turning two-factor off.
 *
 * @param open - Whether the dialog is open.
 * @param onOpenChange - Called when the dialog requests an open state change.
 */
export function DisableTwoFactorDialog({ open, onOpenChange }: DisableTwoFactorDialogProps) {
  const { authClient, localization } = useAuth()
  const { localization: twoFactorLocalization } = useAuthPlugin(twoFactorPlugin)
  const { isPending: isResolvingPasswordRequirement, requiresPassword } =
    useTwoFactorPasswordRequirement()

  const disableOptions = disableTwoFactorOptions(authClient as TwoFactorAuthClient)
  const { mutateAsync: disableTwoFactor, isPending: isDisabling } = useMutation({
    ...disableOptions,
    // The dialog shows the error: a wrong password on its field, anything else below the form.
    meta: { ...disableOptions.meta, errorPresentation: "inline" },
    onSuccess: () => {
      toast.success(twoFactorLocalization.twoFactorDisabled)
      onOpenChange(false)
    },
  })

  const isPending = isDisabling || isResolvingPasswordRequirement

  const runAuthAction = useAuthPromiseAction()
  const form = useAuthForm({
    defaultValues: { password: "" },
    onSubmit: ({ value, formApi }) =>
      runAuthAction(
        authCall(() => disableTwoFactor(requiresPassword ? { password: value.password } : {})).pipe(
          showInvalidPasswordOnField(formApi, "password", localization),
        ),
      ),
  })

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <form.AppForm>
          <form.AuthFormRoot className="flex flex-col gap-6">
            <AlertDialogHeader>
              <AlertDialogMedia className="bg-destructive/10 text-destructive dark:bg-destructive/20 dark:text-destructive">
                <ShieldAlert />
              </AlertDialogMedia>

              <AlertDialogTitle>{twoFactorLocalization.disableTwoFactor}</AlertDialogTitle>

              <AlertDialogDescription>
                {requiresPassword
                  ? twoFactorLocalization.passwordConfirmation
                  : twoFactorLocalization.twoFactorDescription}
              </AlertDialogDescription>
            </AlertDialogHeader>

            {requiresPassword && (
              <form.AppField name="password">
                {(field) => (
                  <Field data-invalid={isAuthFormFieldInvalid(field.state.meta)}>
                    <FieldLabel htmlFor="disable-two-factor-password">
                      {localization.auth.password}
                    </FieldLabel>

                    <Input
                      id="disable-two-factor-password"
                      name={field.name}
                      type="password"
                      autoComplete="current-password"
                      autoFocus
                      required
                      placeholder={localization.auth.passwordPlaceholder}
                      disabled={isPending}
                      aria-invalid={isAuthFormFieldInvalid(field.state.meta)}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />

                    <field.AuthFormFieldError />
                  </Field>
                )}
              </form.AppField>
            )}

            <form.AuthFormServerError />

            <AlertDialogFooter>
              <AlertDialogCancel disabled={isPending}>
                {localization.settings.cancel}
              </AlertDialogCancel>

              <form.AuthFormSubmitButton
                isPending={isPending}
                variant="destructive"
                disabled={isPending}
              >
                {twoFactorLocalization.disableTwoFactor}
              </form.AuthFormSubmitButton>
            </AlertDialogFooter>
          </form.AuthFormRoot>
        </form.AppForm>
      </AlertDialogContent>
    </AlertDialog>
  )
}
