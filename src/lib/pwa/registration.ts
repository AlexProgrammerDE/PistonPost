import { Deferred, Effect, Exit, Schema } from "effect"

/** The service worker could not be registered. */
export class AppWorkerError extends Schema.TaggedError<
  AppWorkerError,
  { readonly brand: unique symbol }
>()("AppWorkerError", { cause: Schema.Unknown }) {}

const createAppWorkerRegistration = Effect.gen(function* () {
  // The virtual development client does not register a worker in TanStack's SSR document.
  if (import.meta.env.DEV) {
    return yield* Effect.tryPromise({
      try: () =>
        navigator.serviceWorker.register(`${import.meta.env.BASE_URL}dev-sw.js?dev-sw`, {
          type: "module",
          scope: import.meta.env.BASE_URL,
        }),
      catch: (cause) => AppWorkerError.make({ cause }),
    })
  }
  const { registerSW } = yield* Effect.tryPromise({
    try: () => import("virtual:pwa-register"),
    catch: (cause) => AppWorkerError.make({ cause }),
  })
  // Adapts the vite-plugin-pwa registration callbacks.
  return yield* Effect.callback<ServiceWorkerRegistration, AppWorkerError>((resume) => {
    void registerSW({
      immediate: true,
      onRegisteredSW: (_, registration) => {
        resume(
          registration
            ? Effect.succeed(registration)
            : Effect.fail(
                AppWorkerError.make({ cause: "Service worker registration is unavailable" }),
              ),
        )
      },
      onRegisterError: (cause: unknown) => {
        resume(Effect.fail(AppWorkerError.make({ cause })))
      },
      onNeedReload: () => {
        // Only offline assets are cached. Updates need no reload that could interrupt a post.
      },
    })
  })
})

let registration: Deferred.Deferred<ServiceWorkerRegistration, AppWorkerError> | undefined

/**
 * Registers the app's service worker once per page. Later calls share the first registration, and a
 * failed or interrupted one is tried again on the next call.
 */
export const registerAppWorker = Effect.gen(function* () {
  if (registration) return yield* Deferred.await(registration)
  const pending = yield* Deferred.make<ServiceWorkerRegistration, AppWorkerError>()
  registration = pending
  return yield* createAppWorkerRegistration.pipe(
    Effect.onExit((exit) => {
      if (Exit.isFailure(exit)) registration = undefined
      return Deferred.done(pending, exit)
    }),
  )
})

/** Registers the service worker if needed, then waits until one controls this page's scope. */
export const getActiveAppWorker = registerAppWorker.pipe(
  Effect.andThen(Effect.promise(() => navigator.serviceWorker.ready)),
)
