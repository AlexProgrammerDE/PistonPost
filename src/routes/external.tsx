import { Link, createFileRoute } from "@tanstack/react-router"
import { Schema, Effect, Option } from "effect"
import { ArrowLeft, ExternalLink, TriangleAlert } from "lucide-react"

import { ButtonLink } from "@/components/ButtonLink"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { ButtonGroup } from "@/components/ui/button-group"
import { userLinkClickedProperties } from "@/lib/integrations/analytics-events"
import { captureAnalyticsEvent } from "@/lib/integrations/posthog-client"
import {
  MAX_USER_GENERATED_URL_LENGTH,
  externalLinkDestination,
  safeExternalUserGeneratedUrl,
  userGeneratedLinkRel,
} from "@/lib/user-generated-link"

const externalLinkSearchSchema = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(MAX_USER_GENERATED_URL_LENGTH)).pipe(
    Schema.catchDecoding(() => Effect.sync(() => Option.some(""))),
    Schema.withDecodingDefaultType(Effect.sync(() => "" as const)),
  ),
})

export const Route = createFileRoute("/external")({
  validateSearch: Schema.toStandardSchemaV1(externalLinkSearchSchema, {
    parseOptions: { errors: "all" },
  }),
  headers: () => ({ "Cache-Control": "private, no-store" }),
  head: () => ({
    meta: [
      { title: "External link · PistonPost" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: ExternalLinkWarning,
})

function ExternalLinkWarning() {
  const { url } = Route.useSearch()
  const destination = safeExternalUserGeneratedUrl(url)

  return (
    <main className="mx-auto grid min-h-[65svh] w-full max-w-3xl place-items-center px-4 py-16">
      {destination ? (
        <Alert className="w-full max-w-lg">
          <ExternalLink aria-hidden="true" />
          <AlertTitle role="heading" aria-level={1}>
            Open an external link?
          </AlertTitle>
          <AlertDescription layout="stack">
            <p>
              This link goes to {externalLinkDestination(destination)}. External sites have their
              own privacy and security policies.
            </p>
            <code className="border-y py-3 text-xs break-all text-muted-foreground">
              {destination}
            </code>
          </AlertDescription>
          <ButtonGroup aria-label="External link actions" className="col-start-2 mt-4 flex-wrap">
            <ButtonLink
              render={
                <a
                  href={destination}
                  rel={userGeneratedLinkRel(true)}
                  aria-label="Open external link"
                  onClick={() => {
                    const destinationUrl = new URL(destination)
                    if (destinationUrl.protocol === "mailto:") return
                    captureAnalyticsEvent(
                      "outbound_link_clicked",
                      userLinkClickedProperties(destinationUrl, "link_warning_page"),
                    )
                  }}
                />
              }
            >
              Open link
              <ExternalLink aria-hidden="true" data-icon="inline-end" />
            </ButtonLink>
            <ButtonLink variant="outline" render={<Link to="/" />}>
              <ArrowLeft aria-hidden="true" data-icon="inline-start" />
              Back to PistonPost
            </ButtonLink>
          </ButtonGroup>
        </Alert>
      ) : (
        <Alert variant="destructive" className="w-full max-w-lg">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle role="heading" aria-level={1}>
            Link unavailable
          </AlertTitle>
          <AlertDescription>
            This link is missing or uses a link type PistonPost does not allow.
          </AlertDescription>
          <ButtonLink className="col-start-2 mt-4 w-fit" variant="outline" render={<Link to="/" />}>
            <ArrowLeft aria-hidden="true" data-icon="inline-start" />
            Back to PistonPost
          </ButtonLink>
        </Alert>
      )}
    </main>
  )
}
