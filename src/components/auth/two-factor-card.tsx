"use client"

import { useSession } from "@better-auth-ui/react"
import { useAtomSet } from "@effect/atom-react"
import { TriangleAlert } from "lucide-react"
import { type SubmitEvent, useState } from "react"

import { authClient } from "@/auth/client"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import {
  disableTwoFactorAtom,
  enableTwoFactorAtom,
  verifyTwoFactorAtom,
} from "@/lib/two-factor-atoms"
import { cn } from "@/lib/utils"

function formText(form: HTMLFormElement, name: string) {
  const entry = new FormData(form).get(name)
  return typeof entry === "string" ? entry : ""
}

type SetupState =
  | { readonly status: "idle" }
  | {
      readonly status: "verify"
      readonly totpURI: string
      readonly backupCodes: readonly string[]
    }

export function TwoFactorCard({ className }: { readonly className?: string }) {
  const session = useSession(authClient)
  const [setup, setSetup] = useState<SetupState>({ status: "idle" })
  const [error, setError] = useState<string>()
  const [isPending, setIsPending] = useState(false)
  const enableTwoFactor = useAtomSet(enableTwoFactorAtom)
  const verifyTwoFactor = useAtomSet(verifyTwoFactorAtom)
  const disableTwoFactor = useAtomSet(disableTwoFactorAtom)
  const enabled = session.data?.user.twoFactorEnabled === true
  const feedback = { setError, setPending: setIsPending }

  function enable(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    enableTwoFactor({
      ...feedback,
      client: authClient.twoFactor,
      password: formText(event.currentTarget, "password"),
      onSetup: ({ totpURI, backupCodes }) => {
        setSetup({ status: "verify", totpURI, backupCodes })
      },
    })
  }

  function verify(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    verifyTwoFactor({
      ...feedback,
      client: authClient.twoFactor,
      code: formText(event.currentTarget, "code").trim(),
      onVerified: () => {
        setSetup({ status: "idle" })
      },
      refetch: session.refetch,
    })
  }

  function disable(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    disableTwoFactor({
      ...feedback,
      client: authClient.twoFactor,
      password: formText(event.currentTarget, "password"),
      refetch: session.refetch,
    })
  }

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">Two-factor authentication</h2>
        <p className="text-sm text-muted-foreground">
          Require a rotating authenticator code after your password.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Authenticator app</CardTitle>
          <CardDescription>
            Keep the recovery codes somewhere safe. Each code works once.
          </CardDescription>
          <CardAction>
            <Badge variant={enabled ? "secondary" : "outline"}>
              {enabled ? "Enabled" : "Not enabled"}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent>
          {error && (
            <Alert variant="destructive" className="mb-5">
              <TriangleAlert />
              <AlertTitle>Security change failed</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {setup.status === "verify" ? (
            <form onSubmit={verify}>
              <FieldGroup>
                <Field>
                  <Label htmlFor="totp-uri">Authenticator setup URI</Label>
                  <Input id="totp-uri" value={setup.totpURI} readOnly />
                  <FieldDescription>
                    Paste this URI into your authenticator app, then enter its six-digit code.
                  </FieldDescription>
                </Field>
                <Field>
                  <Label htmlFor="totp-code">Verification code</Label>
                  <Input
                    id="totp-code"
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    disabled={isPending}
                  />
                  <FieldError>{error}</FieldError>
                </Field>
                <div className="rounded-md border bg-muted/40 p-4">
                  <p className="mb-3 text-sm font-medium">Recovery codes</p>
                  <div className="grid gap-2 font-mono text-xs sm:grid-cols-2">
                    {setup.backupCodes.map((backupCode) => (
                      <code key={backupCode}>{backupCode}</code>
                    ))}
                  </div>
                </div>
                <Button type="submit" disabled={isPending}>
                  {isPending && <Spinner />}
                  Verify and enable
                </Button>
              </FieldGroup>
            </form>
          ) : (
            <form onSubmit={enabled ? disable : enable}>
              <FieldGroup>
                <Field>
                  <Label htmlFor="two-factor-password">Current password</Label>
                  <Input
                    id="two-factor-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    disabled={isPending}
                  />
                  <FieldDescription>
                    Re-enter your password to confirm this security change.
                  </FieldDescription>
                </Field>
                <Button
                  type="submit"
                  variant={enabled ? "destructive" : "default"}
                  disabled={isPending}
                >
                  {isPending && <Spinner />}
                  {enabled
                    ? "Disable two-factor authentication"
                    : "Set up two-factor authentication"}
                </Button>
              </FieldGroup>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
