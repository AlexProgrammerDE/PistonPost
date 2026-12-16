import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"

export type TwoFactorSetup = {
  readonly totpURI: string
  readonly backupCodes: readonly string[]
}

/** A Better Auth client response. `error` is set when the server rejects the request. */
type AuthResponse<A> = { readonly data?: A | null; readonly error?: unknown }

/** The Better Auth two-factor client methods the card calls. */
export type TwoFactorClient = {
  readonly enable: (input: {
    readonly password: string
  }) => Promise<
    AuthResponse<{ readonly method: "otp" } | ({ readonly method: "totp" } & TwoFactorSetup)>
  >
  readonly verifyTotp: (input: { readonly code: string }) => Promise<AuthResponse<unknown>>
  readonly disable: (input: { readonly password: string }) => Promise<AuthResponse<unknown>>
}

/** The card's state setters. Each action clears the error and shows a pending state while it calls Better Auth. */
type TwoFactorFeedback = {
  readonly setError: (error: string | undefined) => void
  readonly setPending: (pending: boolean) => void
}

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a factory for the base class.
class TwoFactorError extends Schema.TaggedError<
  TwoFactorError,
  { readonly brand: unique symbol }
>()("TwoFactorError", { cause: Schema.Unknown }) {}

const ENABLE_FAILED = "Two-factor setup could not be started. Check your password and try again."
const VERIFY_FAILED = "That verification code was not accepted."
const DISABLE_FAILED = "Two-factor authentication could not be disabled. Check your password."

/** Calls Better Auth with the pending state shown. A rejected call shows the same message as an error response. */
function securityChange<A>(
  { setError, setPending }: TwoFactorFeedback,
  call: () => Promise<A>,
  failureMessage: string,
) {
  return Effect.sync(() => {
    setError(undefined)
    setPending(true)
  }).pipe(
    Effect.andThen(
      Effect.tryPromise({ try: call, catch: (cause) => TwoFactorError.make({ cause }) }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        setPending(false)
      }),
    ),
    Effect.tapError(() =>
      Effect.sync(() => {
        setError(failureMessage)
      }),
    ),
  )
}

/** The card already shows each failure, so the action ends quietly. */
function ignoreFailure<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(Effect.catch(() => Effect.logDebug("Two-factor authentication action failed")))
}

function refetchSession(refetch: () => Promise<unknown>) {
  return Effect.tryPromise({ try: refetch, catch: (cause) => TwoFactorError.make({ cause }) })
}

/** Starts TOTP setup and hands the setup URI and recovery codes to the card. */
export const enableTwoFactorAtom = appRuntime
  .fn(
    Effect.fn("TwoFactor.enable")(function* ({
      client,
      password,
      onSetup,
      ...feedback
    }: TwoFactorFeedback & {
      readonly client: TwoFactorClient
      readonly password: string
      readonly onSetup: (setup: TwoFactorSetup) => void
    }) {
      const result = yield* securityChange(
        feedback,
        () => client.enable({ password }),
        ENABLE_FAILED,
      )
      const setup = result.data
      if (result.error || setup?.method !== "totp") {
        feedback.setError(ENABLE_FAILED)
        return
      }
      onSetup({ totpURI: setup.totpURI, backupCodes: setup.backupCodes })
    }, ignoreFailure),
  )
  .pipe(Atom.keepAlive)

/** Confirms the first authenticator code, which turns two-factor authentication on. */
export const verifyTwoFactorAtom = appRuntime
  .fn(
    Effect.fn("TwoFactor.verify")(function* ({
      client,
      code,
      onVerified,
      refetch,
      ...feedback
    }: TwoFactorFeedback & {
      readonly client: TwoFactorClient
      readonly code: string
      readonly onVerified: () => void
      readonly refetch: () => Promise<unknown>
    }) {
      const result = yield* securityChange(
        feedback,
        () => client.verifyTotp({ code }),
        VERIFY_FAILED,
      )
      if (result.error) {
        feedback.setError(VERIFY_FAILED)
        return
      }
      onVerified()
      yield* refetchSession(refetch)
    }, ignoreFailure),
  )
  .pipe(Atom.keepAlive)

/** Turns two-factor authentication off after the password check. */
export const disableTwoFactorAtom = appRuntime
  .fn(
    Effect.fn("TwoFactor.disable")(function* ({
      client,
      password,
      refetch,
      ...feedback
    }: TwoFactorFeedback & {
      readonly client: TwoFactorClient
      readonly password: string
      readonly refetch: () => Promise<unknown>
    }) {
      const result = yield* securityChange(
        feedback,
        () => client.disable({ password }),
        DISABLE_FAILED,
      )
      if (result.error) {
        feedback.setError(DISABLE_FAILED)
        return
      }
      yield* refetchSession(refetch)
    }, ignoreFailure),
  )
  .pipe(Atom.keepAlive)
