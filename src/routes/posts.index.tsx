import { createFileRoute, redirect } from "@tanstack/react-router"
import { Effect } from "effect"

import { runRouteEffect } from "@/lib/route-effect"
import { getCurrentSession } from "@/server/session"

export const Route = createFileRoute("/posts/")({
  beforeLoad: ({ location }) =>
    runRouteEffect(
      Effect.gen(function* () {
        const session = yield* Effect.promise(() => getCurrentSession())
        if (!session) {
          return yield* Effect.fail(
            redirect({
              to: "/auth/$authView",
              params: { authView: "sign-in" },
              search: { redirectTo: location.href },
            }),
          )
        }

        if (!session.user.username) {
          return yield* Effect.fail(
            redirect({
              to: "/settings/$settingsView",
              params: { settingsView: "profile" },
              replace: true,
            }),
          )
        }

        return yield* Effect.fail(
          redirect({
            to: "/user/$username",
            params: { username: session.user.username },
            replace: true,
          }),
        )
      }),
    ),
})
