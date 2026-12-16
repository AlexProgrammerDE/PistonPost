import { describe, expect, mock } from "bun:test"

import { Effect } from "effect"
import { AtomRegistry } from "effect/reactivity"

import {
  disableTwoFactorAtom,
  enableTwoFactorAtom,
  type TwoFactorClient,
  type TwoFactorSetup,
  verifyTwoFactorAtom,
} from "@/lib/two-factor-atoms"
import { effectTest } from "@/tests/effect-test"
import { failedRequest } from "@/tests/run-test-effect"
import { settle } from "@/tests/test-time"

function card() {
  const errors: (string | undefined)[] = []
  const pending: boolean[] = []
  return {
    errors,
    pending,
    feedback: {
      setError: (error: string | undefined) => {
        errors.push(error)
      },
      setPending: (value: boolean) => {
        pending.push(value)
      },
    },
  }
}

const setup: TwoFactorSetup = { totpURI: "otpauth://totp/pistonpost", backupCodes: ["a1", "b2"] }

function client(overrides: Partial<TwoFactorClient> = {}): TwoFactorClient {
  return {
    enable: () => Promise.resolve({ data: { method: "totp" as const, ...setup } }),
    verifyTotp: () => Promise.resolve({ data: {} }),
    disable: () => Promise.resolve({ data: {} }),
    ...overrides,
  }
}

describe("two-factor atoms", () => {
  effectTest("enable hands the TOTP setup to the card", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make()
      const state = card()
      const enable = mock(client().enable)
      const onSetup = mock((_setup: TwoFactorSetup) => undefined)

      registry.set(enableTwoFactorAtom, {
        ...state.feedback,
        client: client({ enable }),
        password: "hunter22",
        onSetup,
      })
      yield* settle

      expect(enable).toHaveBeenCalledWith({ password: "hunter22" })
      expect(onSetup).toHaveBeenCalledWith(setup)
      expect(state.errors).toEqual([undefined])
      expect(state.pending).toEqual([true, false])
    }),
  )

  effectTest("enable shows the setup error for a rejected password or a non-TOTP response", () =>
    Effect.gen(function* () {
      const responses: Awaited<ReturnType<TwoFactorClient["enable"]>>[] = [
        { error: { status: 400 } },
        { data: { method: "otp" } },
        { data: null },
      ]
      for (const response of responses) {
        const registry = AtomRegistry.make()
        const state = card()
        const onSetup = mock((_setup: TwoFactorSetup) => undefined)

        registry.set(enableTwoFactorAtom, {
          ...state.feedback,
          client: client({ enable: () => Promise.resolve(response) }),
          password: "wrong",
          onSetup,
        })
        yield* settle

        expect(onSetup).not.toHaveBeenCalled()
        expect(state.errors.at(-1)).toBe(
          "Two-factor setup could not be started. Check your password and try again.",
        )
        expect(state.pending).toEqual([true, false])
      }
    }),
  )

  effectTest("verify returns the card to idle and refreshes the session", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make()
      const state = card()
      const verifyTotp = mock(client().verifyTotp)
      const onVerified = mock(() => undefined)
      const refetch = mock(() => Promise.resolve())

      registry.set(verifyTwoFactorAtom, {
        ...state.feedback,
        client: client({ verifyTotp }),
        code: "123456",
        onVerified,
        refetch,
      })
      yield* settle

      expect(verifyTotp).toHaveBeenCalledWith({ code: "123456" })
      expect(onVerified).toHaveBeenCalledTimes(1)
      expect(refetch).toHaveBeenCalledTimes(1)
      expect(state.errors).toEqual([undefined])
    }),
  )

  effectTest("verify keeps the setup open when the code is rejected", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make()
      const state = card()
      const onVerified = mock(() => undefined)
      const refetch = mock(() => Promise.resolve())

      registry.set(verifyTwoFactorAtom, {
        ...state.feedback,
        client: client({ verifyTotp: () => Promise.resolve({ error: { status: 401 } }) }),
        code: "000000",
        onVerified,
        refetch,
      })
      yield* settle

      expect(onVerified).not.toHaveBeenCalled()
      expect(refetch).not.toHaveBeenCalled()
      expect(state.errors.at(-1)).toBe("That verification code was not accepted.")
      expect(state.pending).toEqual([true, false])
    }),
  )

  effectTest("disable refreshes the session after success", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make()
      const state = card()
      const disable = mock(client().disable)
      const refetch = mock(() => Promise.resolve())

      registry.set(disableTwoFactorAtom, {
        ...state.feedback,
        client: client({ disable }),
        password: "hunter22",
        refetch,
      })
      yield* settle

      expect(disable).toHaveBeenCalledWith({ password: "hunter22" })
      expect(refetch).toHaveBeenCalledTimes(1)
      expect(state.errors).toEqual([undefined])
    }),
  )

  effectTest("disable shows an error and clears the pending state when the request fails", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make()
      const state = card()
      const refetch = mock(() => Promise.resolve())

      registry.set(disableTwoFactorAtom, {
        ...state.feedback,
        client: client({ disable: () => failedRequest(new Error("offline")) }),
        password: "hunter22",
        refetch,
      })
      yield* settle

      expect(refetch).not.toHaveBeenCalled()
      expect(state.errors.at(-1)).toBe(
        "Two-factor authentication could not be disabled. Check your password.",
      )
      expect(state.pending).toEqual([true, false])
    }),
  )
})
