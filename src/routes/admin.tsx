import { authQueryKeys, ensureSession } from "@better-auth-ui/core"
import type { QueryClient } from "@tanstack/react-query"
import { Outlet, createFileRoute, notFound, redirect } from "@tanstack/react-router"
import { createIsomorphicFn } from "@tanstack/react-start"
import { Effect } from "effect"

import { authClient } from "@/auth/client"
import { runRouteEffect } from "@/lib/route-effect"
import { getCurrentSession } from "@/server/session"

const ensureAdminSession = createIsomorphicFn()
  .server((queryClient: QueryClient) =>
    // oxlint-disable-next-line typescript/no-deprecated -- RouterQueryClient overrides ensureQueryData to stop loader retries; query() would skip that policy.
    queryClient.ensureQueryData({
      queryKey: authQueryKeys.session,
      queryFn: () => getCurrentSession(),
    }),
  )
  .client((queryClient) => ensureSession(queryClient, authClient))

export const Route = createFileRoute("/admin")({
  // Server functions still enforce administrator access. This guard only routes
  // signed-out people to sign in and hides the admin screens from everyone else.
  beforeLoad: ({ context: { queryClient }, location }) =>
    runRouteEffect(
      Effect.gen(function* () {
        const session = yield* Effect.promise(() => ensureAdminSession(queryClient))
        if (!session) {
          return yield* Effect.fail(
            redirect({
              to: "/auth/$authView",
              params: { authView: "sign-in" },
              search: { redirectTo: location.href },
            }),
          )
        }
        if (session.user.role !== "admin" || session.user.banned === true) {
          return yield* Effect.fail(notFound())
        }
        return undefined
      }),
    ),
  head: () => ({ meta: [{ name: "robots", content: "noindex, nofollow" }] }),
  component: Outlet,
})
