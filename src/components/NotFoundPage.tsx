import { Link } from "@tanstack/react-router"
import { ArrowLeft, FileQuestion } from "lucide-react"

import { ButtonLink } from "@/components/ButtonLink"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"

export function NotFoundPage() {
  return (
    <main className="mx-auto grid min-h-[65svh] w-full max-w-3xl place-items-center px-4 py-16">
      <NotFoundPanel heading="h1" />
    </main>
  )
}

// Account layouts already provide a main landmark and a page heading.
export function NotFoundPanel({ heading: Heading = "h2" }: { readonly heading?: "h1" | "h2" }) {
  return (
    <Empty variant="outline" className="w-full max-w-xl">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileQuestion aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>
          <Heading>Page not found</Heading>
        </EmptyTitle>
        <EmptyDescription>The address may be wrong, or the page may have moved.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <ButtonLink render={<Link to="/" />}>
          <ArrowLeft aria-hidden="true" data-icon="inline-start" />
          Back to latest posts
        </ButtonLink>
      </EmptyContent>
    </Empty>
  )
}
