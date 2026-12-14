import type { TurnstileInstance } from "@marsidev/react-turnstile"
import { Duration, Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"

import { appRuntime } from "@/lib/atom-runtime"
import { HUMAN_VERIFICATION_ERROR_MESSAGE, type TurnstileAction } from "@/lib/turnstile"

const WIDGET_POLL_INTERVAL = Duration.millis(100)
const WIDGET_READY_TIMEOUT = Duration.seconds(10)
const CHALLENGE_TIMEOUT_MS = 60_000

/** The error every failed challenge gives. Callers show its message. */
class TurnstileChallengeError extends Schema.TaggedError<
  TurnstileChallengeError,
  { readonly brand: unique symbol }
>()("TurnstileChallengeError", { message: Schema.String }) {}

export function challengeError() {
  return TurnstileChallengeError.make({ message: HUMAN_VERIFICATION_ERROR_MESSAGE })
}

type WidgetRef = { readonly current: TurnstileInstance | null }
type PendingRef = { current: (() => void) | null }

/** Waits for the widget to render, checking every 100 ms for up to ten seconds. */
const waitForWidget = Effect.fn("TurnstileChallenge.waitForWidget")(
  function* (widget: WidgetRef) {
    while (!widget.current) yield* Effect.sleep(WIDGET_POLL_INTERVAL)
    return widget.current
  },
  Effect.timeoutOrElse({
    duration: WIDGET_READY_TIMEOUT,
    orElse: () => Effect.fail(challengeError()),
  }),
)

/**
 * Runs one challenge and gives its token. A widget error, expiry, timeout or reset sets off
 * `pending` and fails the challenge. It stays alive, so the caller always gets an answer, even when
 * the form closes.
 */
export const runChallengeAtom = Atom.family((_action: TurnstileAction) =>
  appRuntime
    .fn(
      Effect.fn("TurnstileChallenge.execute")(function* ({
        widget,
        pending,
      }: {
        readonly widget: WidgetRef
        readonly pending: PendingRef
      }) {
        const instance = yield* waitForWidget(widget)
        const failed = Effect.callback<never, TurnstileChallengeError>((resume) => {
          pending.current = () => {
            resume(Effect.fail(challengeError()))
          }
        })
        const solved = Effect.try({
          try: () => {
            instance.reset()
            instance.execute()
          },
          catch: challengeError,
        }).pipe(
          Effect.andThen(
            Effect.tryPromise({
              try: () => instance.getResponsePromise(CHALLENGE_TIMEOUT_MS, 250),
              catch: challengeError,
            }),
          ),
        )
        return yield* Effect.raceFirst(failed, solved).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              instance.reset()
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              pending.current = null
            }),
          ),
        )
      }),
    )
    .pipe(Atom.keepAlive),
)
