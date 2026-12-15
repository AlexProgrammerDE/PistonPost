import { createFileRoute, redirect } from "@tanstack/react-router"
import { Effect } from "effect"

import { runRouteEffect } from "@/lib/route-effect"

export const Route = createFileRoute("/auth/")({
  beforeLoad: () =>
    runRouteEffect(
      Effect.fail(redirect({ to: "/auth/$authView", params: { authView: "sign-in" } })),
    ),
})
