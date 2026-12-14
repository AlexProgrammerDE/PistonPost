import { getRequest } from "@tanstack/react-start/server"
import type { Effect } from "effect"

import { runServerEffect } from "./server-function-failure"

/** TanStack owns the request; native programs inherit its cancellation signal. */
export function runRequestEffect<A, E>(program: Effect.Effect<A, E>) {
  return runServerEffect(program, { signal: getRequest().signal })
}

/**
 * Adapts a server route program to a TanStack server handler. Each request runs one program, which
 * inherits the request cancellation signal. The program answers expected failures with a response.
 */
export function routeHandler<Arguments extends { readonly request: Request }, E>(
  program: (arguments_: Arguments) => Effect.Effect<Response, E>,
) {
  return (arguments_: Arguments) =>
    runServerEffect(program(arguments_), { signal: arguments_.request.signal })
}
