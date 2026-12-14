import { authQueryKeys } from "@better-auth-ui/core"
import type { QueryClient } from "@tanstack/react-query"
import { Effect, Record, Schema } from "effect"
import { Atom } from "effect/reactivity"
import { toast } from "sonner"

import type { NotificationPreference } from "@/domain/validation"
import { appRuntime } from "@/lib/atom-runtime"
import { profileSaveErrors, type ProfileSaveErrors } from "@/lib/profile-save-error"
import { updateNotificationPreference, updateProfile } from "@/server/settings"

class SettingsSaveError extends Schema.TaggedError<
  SettingsSaveError,
  { readonly brand: unique symbol }
>()("SettingsSaveError", { cause: Schema.Unknown }) {}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => SettingsSaveError.make({ cause }) })
}

type ProfileValues = Parameters<typeof updateProfile>[0]["data"]

const noProfileSaveErrors: ProfileSaveErrors = { form: null, fields: {} }

/**
 * Saves the public profile and refreshes everything that shows it. A failure shows validation
 * messages on their fields and other failures as the server's message, or a general one. It stays
 * alive, so a save finishes after the page closes.
 */
export const saveProfileAtom = appRuntime
  .fn(
    Effect.fn("ProductSettings.saveProfile")(function* ({
      value,
      queryClient,
      showErrors,
    }: {
      readonly value: ProfileValues
      readonly queryClient: QueryClient
      readonly showErrors: (errors: ProfileSaveErrors) => void
    }) {
      showErrors(noProfileSaveErrors)
      yield* Effect.gen(function* () {
        yield* attempt(() => updateProfile({ data: value }))
        yield* Effect.all(
          [
            attempt(() => queryClient.invalidateQueries({ queryKey: ["profiles"] })),
            // Feed cards link to the author's username, which a rename changes.
            attempt(() => queryClient.invalidateQueries({ queryKey: ["posts"] })),
            attempt(() => queryClient.invalidateQueries({ queryKey: authQueryKeys.session })),
          ],
          { concurrency: "unbounded" },
        )
        toast.success("Profile updated")
      }).pipe(
        Effect.catchTag("SettingsSaveError", ({ cause }) =>
          Effect.sync(() => {
            showErrors(profileSaveErrors(cause, Record.keys(value)))
          }),
        ),
      )
    }),
  )
  .pipe(Atom.keepAlive)

/**
 * Saves one notification preference. It is the switch mutation's function, so TanStack Query keeps
 * the pending and error state. It stays alive, so a change finishes after the page closes.
 */
export const saveNotificationPreferenceAtom = Atom.family((preference: NotificationPreference) =>
  appRuntime
    .fn((enabled: boolean) =>
      attempt(() => updateNotificationPreference({ data: { preference, enabled } })),
    )
    .pipe(Atom.keepAlive),
)
