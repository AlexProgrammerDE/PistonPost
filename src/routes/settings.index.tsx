import { createFileRoute, redirect } from "@tanstack/react-router"
import { Effect } from "effect"

import { runRouteEffect } from "@/lib/route-effect"

export const Route = createFileRoute("/settings/")({
  beforeLoad: () =>
    runRouteEffect(
      Effect.fail(redirect({ to: "/settings/$settingsView", params: { settingsView: "profile" } })),
    ),
})
