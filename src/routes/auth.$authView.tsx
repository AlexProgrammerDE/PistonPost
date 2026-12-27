import { createFileRoute, notFound } from "@tanstack/react-router"
import { Effect } from "effect"

import { Auth } from "@/components/auth/auth"
import {
  emailCodeSignInPath,
  getAuthViewLabel,
  validAuthPathSegments,
} from "@/lib/auth-ui-metadata"
import { runRouteEffect } from "@/lib/route-effect"

export const Route = createFileRoute("/auth/$authView")({
  beforeLoad: ({ params }) =>
    runRouteEffect(
      validAuthPathSegments.has(params.authView) ? Effect.void : Effect.fail(notFound()),
    ),
  component: AuthView,
  head: ({ params }) => ({
    meta: [
      {
        title: `${getAuthViewLabel(params.authView)} · PistonPost`,
      },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
})

function AuthView() {
  const { authView } = Route.useParams()
  return (
    <>
      {/* Better Auth UI renders its card title as a div, so the page needs its own heading. */}
      <h1 className="sr-only">{getAuthViewLabel(authView)}</h1>
      {authView === emailCodeSignInPath && (
        <p className="mb-4 max-w-sm text-sm text-muted-foreground">
          Only existing accounts receive sign-in codes. If you’re new, choose Sign up first.
        </p>
      )}
      <Auth path={authView} socialLayout="horizontal" className="w-full max-w-sm" />
    </>
  )
}
