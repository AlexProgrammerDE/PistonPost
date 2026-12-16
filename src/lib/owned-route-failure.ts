import { notFound, redirect } from "@tanstack/react-router"
import { Effect } from "effect"

import { serverFunctionErrorCode, transportFailure } from "@/lib/server-function-error"

function ownedRouteFailure(error: unknown, returnTo: string) {
  const code = serverFunctionErrorCode(error)
  if (code === "UNAUTHENTICATED") {
    return redirect({
      to: "/auth/$authView",
      params: { authView: "sign-in" },
      search: { redirectTo: returnTo },
    })
  }
  if (code === "NOT_FOUND" || code === "FORBIDDEN") return notFound()
  return undefined
}

/**
 * Loads something the viewer must own for a route. A failed load becomes the route response:
 * sign-in for a signed-out visitor, and not found for a missing item or one owned by someone else,
 * so the page reveals nothing about other people's content. Transport errors pass through unchanged.
 */
export function loadOwned<A>(load: () => Promise<A>, returnTo: string) {
  return Effect.tryPromise({
    try: load,
    catch: (error) => ownedRouteFailure(error, returnTo) ?? transportFailure(error),
  })
}
