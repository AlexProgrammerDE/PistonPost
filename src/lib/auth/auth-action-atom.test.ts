import { expect } from "bun:test"
import assert from "node:assert/strict"

import { Console, Deferred, Duration, Effect, Exit, Option } from "effect"
import { AtomRegistry } from "effect/reactivity"

import { effectTest } from "@/tests/effect-test"
import { failedRequest, runTestExit, runTestPromise } from "@/tests/run-test-effect"
import { settle } from "@/tests/test-time"

import {
  authActionAtom,
  redactAuthConsole,
  authCall,
  type AuthCallError,
  authPromiseActionAtom,
} from "./auth-action-atom"

// The same steps as useAtomSet(atom, { mode: "promise" }).
function runPromise(
  registry: AtomRegistry.AtomRegistry,
  atom: ReturnType<typeof authPromiseActionAtom>,
  action: Effect.Effect<unknown, AuthCallError>,
) {
  registry.set(atom, action)
  return runTestExit(
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The promise atom fails with the original Better Auth error, which TanStack Form reads, so its error type is unknown.
    AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }),
  )
}

/** Waits for the Promise on the real clock and succeeds with `None` when it does not settle. */
function settleWithin<A>(promise: Promise<A>, timeout: Duration.Input) {
  return Effect.promise(() => promise).pipe(Effect.timeoutOption(timeout))
}

const registry = Effect.acquireRelease(Effect.sync(AtomRegistry.make), (atoms) =>
  Effect.sync(() => {
    atoms.dispose()
  }),
)

function mount(atoms: AtomRegistry.AtomRegistry, atom: Parameters<typeof atoms.mount>[0]) {
  return Effect.acquireRelease(
    Effect.sync(() => atoms.mount(atom)),
    (unmount) => Effect.sync(unmount),
  )
}

effectTest("settles a form action that a submit started after an asynchronous validation", () =>
  Effect.gen(function* () {
    const atoms = yield* registry
    yield* mount(atoms, authActionAtom)
    const formAtom = authPromiseActionAtom("form")
    yield* mount(atoms, formAtom)
    let inner: Promise<Exit.Exit<void, unknown>> | undefined
    // AuthFormRoot starts the submit. TanStack Form awaits async validators and then calls onSubmit,
    // which waits for its own action. The submit waits for onSubmit in turn.
    atoms.set(
      authActionAtom,
      authCall(() =>
        runTestPromise(
          Effect.gen(function* () {
            yield* settle
            const started = runPromise(atoms, formAtom, Effect.void)
            inner = started
            return yield* Effect.promise(() => started)
          }),
        ),
      ),
    )
    yield* Effect.sleep("10 millis")

    if (!inner) assert.fail("The submit did not start its form action.")
    const exit = yield* settleWithin(inner, "200 millis")
    expect(Option.isSome(exit) && Exit.isSuccess(exit.value)).toBe(true)
  }),
)

effectTest("settles two forms that submit at the same time on their own outcomes", () =>
  Effect.gen(function* () {
    const atoms = yield* registry
    const failingAtom = authPromiseActionAtom("failing form")
    const succeedingAtom = authPromiseActionAtom("succeeding form")
    yield* mount(atoms, failingAtom)
    yield* mount(atoms, succeedingAtom)
    const rejection = new Error("Invalid password")
    const finish = yield* Deferred.make<undefined>()
    const succeeding = runPromise(
      atoms,
      succeedingAtom,
      authCall(() => runTestPromise(Deferred.await(finish))),
    )
    const failing = runPromise(
      atoms,
      failingAtom,
      authCall(() => failedRequest(rejection)),
    )

    // The failure settles while the other form is still waiting for its server.
    const failed = yield* settleWithin(failing, "200 millis")
    expect(Option.isSome(failed) && Exit.isFailure(failed.value)).toBe(true)
    if (Option.isSome(failed) && Exit.isFailure(failed.value)) {
      expect(Exit.findErrorOption(failed.value)).toEqual(Option.some(rejection))
    }
    const waiting = yield* settleWithin(succeeding, "20 millis")
    expect(Option.isNone(waiting)).toBe(true)

    yield* Deferred.succeed(finish, undefined)
    const succeeded = yield* settleWithin(succeeding, "200 millis")
    expect(Option.isSome(succeeded) && Exit.isSuccess(succeeded.value)).toBe(true)
  }),
)

effectTest("auth logs omit raw provider errors and unknown labels", () =>
  Effect.gen(function* () {
    const lines: unknown[][] = []
    const sink = yield* Console.Console
    yield* Effect.all(
      [
        Console.error("[Better Auth UI] Image operation failed", new Error("private")),
        Console.error("private", { token: "private" }),
      ],
      { concurrency: 1 },
    ).pipe(
      redactAuthConsole,
      Effect.provideService(Console.Console, {
        ...sink,
        error: (...args: unknown[]) => {
          lines.push(args)
        },
      }),
    )
    expect(lines).toEqual([
      ["auth.action.failed", { operation: "image" }],
      ["auth.action.failed", { operation: "request" }],
    ])
  }),
)
