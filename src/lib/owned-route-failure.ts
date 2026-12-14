import { notFound, redirect } from "@tanstack/react-router"
import { Effect } from "effect"

import { serverFunctionErrorCode } from "@/lib/server-function-error"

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
 * so the page reveals nothing about other people's content. Other failures pass through unchanged.
 */
export function loadOwned<A>(load: () => Promise<A>, returnTo: string) {
  return Effect.promise(load).pipe(
    Effect.catchDefect((error) => {
      const failure = ownedRouteFailure(error, returnTo)
      return failure === undefined ? Effect.die(error) : Effect.fail(failure)
    }),
  )
}
