import { getRequest } from "@tanstack/react-start/server"
import { Effect } from "effect"
import { FetchHttpClient, type HttpClient } from "effect/http"

import type { D1DatabaseClient } from "@/db/d1-database"
import { Database, withDatabase } from "@/db/database-service"

import { runServerEffect } from "./server-function-failure"

/** TanStack owns the request; native programs inherit its cancellation signal. */
export function runRequestEffect<A, E>(program: Effect.Effect<A, E>) {
  return runServerEffect(program, { signal: getRequest().signal })
}

type DatabaseRequestContext = {
  readonly env: Pick<Cloudflare.Env, "DB">
  /** The session that an earlier middleware opened for this request. */
  readonly database?: D1DatabaseClient
}

/** The services every request program can use. */
type RequestServices = Database | HttpClient.HttpClient

/**
 * Runs a request program with the session an earlier middleware opened, or with a new session,
 * and with the fetch-based HTTP client. Failures are mapped to the public server function errors.
 */
export function runWithRequestServices<A, E>(
  program: Effect.Effect<A, E, RequestServices>,
  context: DatabaseRequestContext,
  signal: AbortSignal,
) {
  return runServerEffect(
    (context.database
      ? Effect.provideService(program, Database, { client: context.database })
      : program.pipe(withDatabase(context.env.DB))
    ).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- FetchHttpClient offers its client only as a Layer, and this runs once per request program.
      Effect.provide(FetchHttpClient.layer),
    ),
    { signal },
  )
}

/**
 * Adapts an Effect program to a TanStack server function handler. The program runs with the
 * request's database session and the request cancellation signal. Failures become the public
 * server function errors.
 */
export function effectHandler<Arguments extends { readonly context: DatabaseRequestContext }, A, E>(
  program: (arguments_: Arguments) => Effect.Effect<A, E, RequestServices>,
) {
  return (arguments_: Arguments) =>
    runWithRequestServices(program(arguments_), arguments_.context, getRequest().signal)
}

/**
 * Adapts a server route program to a TanStack server handler. Each request runs one program, which
 * inherits the request cancellation signal. The program answers expected failures with a response.
 */
export function routeHandler<
  Arguments extends { readonly request: Request; readonly context: DatabaseRequestContext },
  E,
>(program: (arguments_: Arguments) => Effect.Effect<Response, E, RequestServices>) {
  return (arguments_: Arguments) =>
    runWithRequestServices(program(arguments_), arguments_.context, arguments_.request.signal)
}
