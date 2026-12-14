"use client"

import { useSession } from "@better-auth-ui/react"
import { useAtomSet } from "@effect/atom-react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useHydrated, useLocation, useNavigate } from "@tanstack/react-router"
import { Flag, RotateCw, TriangleAlert } from "lucide-react"
import { useRef, useState } from "react"
import { toast } from "sonner"

import { authClient } from "@/auth/client"
import { CharacterCount } from "@/components/CharacterCount"
import { TurnstileChallenge, type TurnstileChallengeHandle } from "@/components/TurnstileChallenge"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Credenza,
  CredenzaBody,
  CredenzaClose,
  CredenzaContent,
  CredenzaDescription,
  CredenzaFooter,
  CredenzaHeader,
  CredenzaTitle,
  CredenzaTrigger,
} from "@/components/ui/credenza"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { InputGroup, InputGroupAddon, InputGroupTextarea } from "@/components/ui/input-group"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import {
  contentReportReasons,
  isContentReportReason,
  type ContentReportReason,
  type ContentReportTarget,
} from "@/lib/content-report"
import { submitContentReportAtom } from "@/lib/content-report-atoms"
import { captureAnalyticsEvent } from "@/lib/integrations/posthog-client"
import { TURNSTILE_ACTIONS } from "@/lib/turnstile"
import { getPublicRuntimeConfig } from "@/server/public-config"

const MAX_REPORT_DETAILS_LENGTH = 1000

export function ContentReportDialog({
  target,
  authorId,
  variant = "ghost",
  size = "sm",
}: {
  readonly target: ContentReportTarget
  /** The author of the reported content. The dialog is hidden from the author. */
  readonly authorId?: string | null
  readonly variant?: "ghost" | "outline"
  readonly size?: "xs" | "sm"
}) {
  const session = useSession(authClient)
  // The server renders without a session, so keep the viewer pending until hydration finishes.
  const hydrated = useHydrated()
  const sessionPending = !hydrated || session.isPending
  const navigate = useNavigate()
  const currentHref = useLocation({ select: (location) => location.href })
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<ContentReportReason>("spam")
  const [details, setDetails] = useState("")
  const turnstile = useRef<TurnstileChallengeHandle>(null)
  const runtimeConfig = useQuery({
    queryKey: ["public-runtime-config"],
    queryFn: () => getPublicRuntimeConfig(),
    enabled: open,
    staleTime: Infinity,
  })
  const submitReport = useAtomSet(submitContentReportAtom, { mode: "promise" })
  const mutation = useMutation({
    mutationFn: () =>
      submitReport({
        target,
        reason,
        details,
        solveChallenge: () => turnstile.current?.execute(),
      }),
    onSuccess: () => {
      captureAnalyticsEvent("report_submitted", { target_type: target.type, reason })
      setOpen(false)
      setReason("spam")
      setDetails("")
      toast.success("Report sent. Thank you for flagging it.")
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "The report could not be sent.")
    },
    onSettled: () => {
      turnstile.current?.reset()
    },
  })

  if (!sessionPending && authorId && session.data?.user.id === authorId) return null

  return (
    <Credenza
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen && !session.data?.user) {
          toast.error("Sign in to report content.", {
            action: {
              label: "Sign in",
              onClick: () =>
                void navigate({
                  to: "/auth/$authView",
                  params: { authView: "sign-in" },
                  search: { redirectTo: currentHref },
                }),
            },
          })
          return
        }
        setOpen(nextOpen)
      }}
    >
      <CredenzaTrigger render={<Button variant={variant} size={size} disabled={sessionPending} />}>
        <Flag aria-hidden="true" data-icon="inline-start" />
        Report
      </CredenzaTrigger>
      <CredenzaContent>
        <CredenzaHeader>
          <CredenzaTitle>Report this {target.type}?</CredenzaTitle>
          <CredenzaDescription>
            A moderator will review the report. Reporting does not remove content automatically.
          </CredenzaDescription>
        </CredenzaHeader>
        <CredenzaBody>
          <FieldGroup>
            <FieldSet>
              <FieldLegend id={`report-reason-${target.type}-${target.id}`} variant="label">
                Reason
              </FieldLegend>
              <RadioGroup
                value={reason}
                onValueChange={(value) => {
                  if (isContentReportReason(value)) setReason(value)
                }}
                aria-labelledby={`report-reason-${target.type}-${target.id}`}
              >
                {contentReportReasons.map((option) => {
                  const optionId = `report-reason-${target.type}-${target.id}-${option.value}`
                  return (
                    <Field key={option.value} orientation="horizontal">
                      <RadioGroupItem id={optionId} value={option.value} />
                      <FieldLabel htmlFor={optionId} className="font-normal">
                        {option.label}
                      </FieldLabel>
                    </Field>
                  )
                })}
              </RadioGroup>
            </FieldSet>
            <Field>
              <FieldLabel htmlFor={`report-details-${target.type}-${target.id}`}>
                Details
              </FieldLabel>
              <InputGroup>
                <InputGroupTextarea
                  id={`report-details-${target.type}-${target.id}`}
                  name="details"
                  value={details}
                  maxLength={MAX_REPORT_DETAILS_LENGTH}
                  rows={4}
                  placeholder="Add context that will help a moderator…"
                  className="resize-y"
                  onChange={(event) => {
                    setDetails(event.currentTarget.value)
                  }}
                />
                <InputGroupAddon align="block-end" bordered className="justify-end">
                  <CharacterCount length={details.length} maxLength={MAX_REPORT_DETAILS_LENGTH} />
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription>
                Optional. Do not include passwords or private data.
              </FieldDescription>
            </Field>
          </FieldGroup>
          {runtimeConfig.isError ? (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>Verification unavailable</AlertTitle>
              <AlertDescription>The report form could not load its spam check.</AlertDescription>
              <AlertAction>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={runtimeConfig.isFetching}
                  onClick={() => void runtimeConfig.refetch()}
                >
                  <RotateCw aria-hidden="true" data-icon="inline-start" />
                  Try again
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          {runtimeConfig.data ? (
            <TurnstileChallenge
              ref={turnstile}
              action={TURNSTILE_ACTIONS.createReport}
              siteKey={runtimeConfig.data.turnstileSiteKey}
            />
          ) : null}
        </CredenzaBody>
        <CredenzaFooter>
          <CredenzaClose disabled={mutation.isPending} render={<Button variant="outline" />}>
            Cancel
          </CredenzaClose>
          <Button
            disabled={mutation.isPending || !runtimeConfig.data}
            onClick={(event) => {
              event.preventDefault()
              mutation.mutate()
            }}
          >
            {mutation.isPending || runtimeConfig.isPending ? (
              <>
                <Spinner aria-hidden="true" data-icon="inline-start" />
                {mutation.isPending ? "Sending…" : "Preparing…"}
              </>
            ) : (
              "Send report"
            )}
          </Button>
        </CredenzaFooter>
      </CredenzaContent>
    </Credenza>
  )
}
