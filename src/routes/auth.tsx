import { Outlet, createFileRoute, redirect } from "@tanstack/react-router"
import { Effect, Schema } from "effect"

import { AuthPageSkeleton } from "@/components/LoadingStates"
import { authSearchSchema } from "@/lib/local-redirect"
import { runRouteEffect } from "@/lib/route-effect"

export const Route = createFileRoute("/auth")({
  validateSearch: Schema.toStandardSchemaV1(authSearchSchema, { parseOptions: { errors: "all" } }),
  beforeLoad: ({ location, search }) => {
    const requestedRedirect = new URLSearchParams(location.searchStr).get("redirectTo")
    // Drop a redirect target that the search schema rejected.
    return runRouteEffect(
      requestedRedirect !== null && search.redirectTo === undefined
        ? Effect.fail(
            redirect({
              href: `${location.pathname}${location.hash ? `#${location.hash}` : ""}`,
              replace: true,
            }),
          )
        : Effect.void,
    )
  },
  head: () => ({ meta: [{ name: "robots", content: "noindex, nofollow" }] }),
  component: AuthLayout,
  pendingComponent: AuthPageSkeleton,
})

function AuthLayout() {
  return (
    <main className="mx-auto flex min-h-[calc(100svh-8rem)] w-full max-w-md items-center px-5 py-12 sm:px-0">
      <section className="w-full" aria-label="Account access">
        <Outlet />
      </section>
    </main>
  )
}
