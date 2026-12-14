"use client"

import { useAtomSet } from "@effect/atom-react"
import { useMutation } from "@tanstack/react-query"
import { createFileRoute, useRouter } from "@tanstack/react-router"
import { CircleAlert, Eye, Mail, Send } from "lucide-react"
import { toast } from "sonner"

import { AdminPage, AdminPageHeader, AdminRouteError } from "@/components/AdminPage"
import { DateTime } from "@/components/DateTime"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import {
  Credenza,
  CredenzaClose,
  CredenzaContent,
  CredenzaDescription,
  CredenzaFooter,
  CredenzaHeader,
  CredenzaTitle,
  CredenzaTrigger,
} from "@/components/ui/credenza"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldGroup } from "@/components/ui/field"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { adminActionAtom } from "@/lib/admin-action-atoms"
import { adminEmailCampaignsDestination } from "@/lib/admin-sections"
import { useAppForm } from "@/lib/forms/app-form"
import { submitMutation } from "@/lib/forms/mutation-submit"
import {
  createEmailCampaign,
  getEmailCampaigns,
  previewEmailCampaign,
  sendEmailCampaign,
  type EmailCampaignInput,
} from "@/server/email-campaigns"

export const Route = createFileRoute("/admin/email-campaigns")({
  loader: () => getEmailCampaigns(),
  head: () => ({ meta: [{ title: "Email campaigns · PistonPost" }] }),
  component: EmailCampaigns,
  errorComponent: () => (
    <AdminRouteError
      current="email-campaigns"
      title={adminEmailCampaignsDestination.label}
      description={emailCampaignsDescription}
    />
  ),
})

const campaignStatusLabels = { draft: "Draft", sending: "Sending", sent: "Sent" } as const

const emailCampaignsDescription =
  "Prepare an optional product update, review the rendered email, then queue it deliberately. Only people who have product emails enabled at delivery time receive it."

const emptyCampaign: EmailCampaignInput = {
  subject: "",
  preview: "",
  heading: "",
  message: "",
  actionLabel: "",
  actionUrl: "",
}

function EmailCampaigns() {
  const campaigns = Route.useLoaderData()
  const router = useRouter()
  const preview = useMutation({
    mutationFn: (data: EmailCampaignInput) => previewEmailCampaign({ data }),
    onError: () => toast.error("The email preview could not be rendered."),
  })
  const runAction = useAtomSet(adminActionAtom, { mode: "promise" })
  const create = useMutation({
    mutationFn: (data: EmailCampaignInput) =>
      runAction({
        run: () => createEmailCampaign({ data }),
        onDone: () => {
          toast.success("Email campaign saved as a draft")
          form.reset()
          preview.reset()
        },
        router,
      }),
    onError: () => toast.error("The campaign could not be saved."),
  })
  const send = useMutation({
    mutationFn: (id: string) =>
      runAction({
        run: () => sendEmailCampaign({ data: { id } }),
        onDone: () => {
          toast.success("Product update queued")
        },
        router,
      }),
    onError: () => toast.error("The campaign could not be queued."),
  })
  const form = useAppForm({
    defaultValues: emptyCampaign,
    onSubmit: ({ value }) => submitMutation(create.mutateAsync, value),
  })

  return (
    <AdminPage current="email-campaigns">
      <AdminPageHeader
        title={adminEmailCampaignsDestination.label}
        description={emailCampaignsDescription}
      />

      <Alert>
        <CircleAlert aria-hidden="true" />
        <AlertTitle>Service updates only</AlertTitle>
        <AlertDescription>
          Cloudflare Email Service does not support marketing campaigns. Use this tool only for
          factual product or service changes, never promotions, sales, or sponsored messages.
        </AlertDescription>
      </Alert>

      <section aria-labelledby="new-campaign-title" className="border-b pb-10">
        <h2 id="new-campaign-title" className="font-semibold">
          New draft
        </h2>
        <form
          className="mt-5"
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          <form.AppForm>
            <FieldGroup size="sm">
              <FieldGroup size="sm" className="grid sm:grid-cols-2">
                <form.AppField name="subject">
                  {(field) => <field.TextField label="Subject" maxLength={160} required />}
                </form.AppField>
                <form.AppField name="preview">
                  {(field) => (
                    <field.TextField
                      label="Inbox preview"
                      description="Keep this useful when the subject is truncated."
                      maxLength={200}
                      required
                    />
                  )}
                </form.AppField>
              </FieldGroup>
              <form.AppField name="heading">
                {(field) => <field.TextField label="Heading" maxLength={120} required />}
              </form.AppField>
              <form.AppField name="message">
                {(field) => (
                  <field.BoundedTextareaField label="Message" maxLength={2000} rows={7} required />
                )}
              </form.AppField>
              <FieldGroup size="sm" className="grid sm:grid-cols-2">
                <form.AppField name="actionLabel">
                  {(field) => (
                    <field.TextField
                      label="Action label"
                      description="Optional. Add both action fields or leave both empty."
                      maxLength={80}
                    />
                  )}
                </form.AppField>
                <form.AppField name="actionUrl">
                  {(field) => <field.TextField label="Action URL" type="url" inputMode="url" />}
                </form.AppField>
              </FieldGroup>
              <Field orientation="horizontal" className="justify-end">
                <ButtonGroup aria-label="Email campaign draft actions">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={preview.isPending}
                    onClick={() => {
                      preview.mutate(form.state.values)
                    }}
                  >
                    {preview.isPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <Eye aria-hidden="true" data-icon="inline-start" />
                    )}
                    {preview.isPending ? "Rendering…" : "Preview"}
                  </Button>
                  <form.SubmitButton>
                    <Mail aria-hidden="true" data-icon="inline-start" />
                    Save draft
                  </form.SubmitButton>
                </ButtonGroup>
              </Field>
            </FieldGroup>
          </form.AppForm>
        </form>
        {preview.data ? (
          <div className="mt-8">
            <Separator className="mb-6" />
            <h3 className="font-medium">Rendered preview</h3>
            <p className="mt-1 text-sm text-muted-foreground">Subject: {preview.data.subject}</p>
            <iframe
              title="Rendered email preview"
              srcDoc={preview.data.html}
              sandbox=""
              className="mt-4 min-h-160 w-full border bg-white"
            />
          </div>
        ) : null}
      </section>

      <section aria-labelledby="campaign-history-title">
        <h2 id="campaign-history-title" className="font-semibold">
          Saved campaigns
        </h2>
        {campaigns.length === 0 ? (
          <Empty variant="flush" size="sm" className="mt-4 min-h-40">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Mail aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No saved campaigns</EmptyTitle>
              <EmptyDescription>No product email drafts have been saved.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ItemGroup variant="divided" className="mt-4">
            {campaigns.map((campaign) => (
              <Item key={campaign.id} variant="flush" inset render={<article />} role="listitem">
                <ItemContent className="min-w-0">
                  <ItemTitle lines="none" className="w-full">
                    {/* line-clamp-none makes the title a block, so the row needs its own flex. */}
                    <span className="flex w-full min-w-0 flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">{campaign.subject}</span>
                      <Badge variant="outline">{campaignStatusLabels[campaign.status]}</Badge>
                    </span>
                  </ItemTitle>
                  <ItemDescription>{campaign.message}</ItemDescription>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {campaign.status === "draft" ? (
                      <>
                        Saved <DateTime value={campaign.createdAt} presentation="absolute" />
                      </>
                    ) : (
                      `${campaign.sent} sent, ${campaign.skipped} skipped, ${campaign.queued} queued`
                    )}
                  </p>
                </ItemContent>
                {campaign.status === "draft" ? (
                  <ItemActions className="basis-full sm:basis-auto">
                    <Credenza>
                      <CredenzaTrigger render={<Button size="sm" />}>
                        <Send aria-hidden="true" data-icon="inline-start" />
                        Queue update
                      </CredenzaTrigger>
                      <CredenzaContent>
                        <CredenzaHeader>
                          <CredenzaTitle>Queue this product update?</CredenzaTitle>
                          <CredenzaDescription>
                            This cannot be recalled after delivery begins. Recipients are selected
                            in small batches and their current preference is checked again before
                            send.
                          </CredenzaDescription>
                        </CredenzaHeader>
                        <CredenzaFooter>
                          <CredenzaClose
                            render={<Button variant="outline" />}
                            disabled={send.isPending}
                          >
                            Keep draft
                          </CredenzaClose>
                          <Button
                            disabled={send.isPending}
                            onClick={() => {
                              send.mutate(campaign.id)
                            }}
                          >
                            {send.isPending ? (
                              <Spinner data-icon="inline-start" />
                            ) : (
                              <Send aria-hidden="true" data-icon="inline-start" />
                            )}
                            {send.isPending ? "Queueing…" : "Queue update"}
                          </Button>
                        </CredenzaFooter>
                      </CredenzaContent>
                    </Credenza>
                  </ItemActions>
                ) : null}
              </Item>
            ))}
          </ItemGroup>
        )}
      </section>
    </AdminPage>
  )
}
