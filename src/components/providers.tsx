import type { AuthConfig } from "@better-auth-ui/core"
import { useAtomSet } from "@effect/atom-react"
import type { QueryClient } from "@tanstack/react-query"
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router"
import { Effect, Schema } from "effect"
import { Atom } from "effect/reactivity"
import type { ComponentPropsWithoutRef, PropsWithChildren } from "react"

import { authClient } from "@/auth/client"
import { AuthProvider } from "@/components/auth/auth-provider"
import { createAuthenticationPlugins } from "@/components/authentication-plugins"
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/domain/validation"
import { appRuntime } from "@/lib/atom-runtime"
import { withAuthReturnRedirect } from "@/lib/auth-return-redirect"
import {
  preserveAvatarSource,
  removeManagedAvatar,
  uploadManagedAvatar,
} from "@/lib/uploads/avatar-upload"

/** Sentence-case labels that match the rest of the interface. */
const authLocalization = {
  auth: {
    forgotPassword: "Forgot password",
    resetPassword: "Reset password",
    signIn: "Sign in",
    signOut: "Sign out",
    signUp: "Sign up",
    verifyEmail: "Verify email",
  },
}

function RouterLink({ href, ...props }: ComponentPropsWithoutRef<AuthConfig["Link"]>) {
  const location = useLocation()
  return <Link to={withAuthReturnRedirect(href, location)} {...props} />
}

class AvatarChangeError extends Schema.TaggedError<
  AvatarChangeError,
  { readonly brand: unique symbol }
>()("AvatarChangeError", { cause: Schema.Unknown }) {}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => AvatarChangeError.make({ cause }) })
}

/** Profiles and post cards show the avatar, so they refetch after it changes. */
function invalidateAvatarQueries(queryClient: QueryClient) {
  return Effect.all(
    [
      attempt(() => queryClient.invalidateQueries({ queryKey: ["profiles"] })),
      attempt(() => queryClient.invalidateQueries({ queryKey: ["posts"] })),
    ],
    { concurrency: "unbounded" },
  )
}

/**
 * Uploads a new avatar and returns its URL. Better Auth UI reports a failure. It stays alive, so an
 * upload finishes after the settings page closes.
 */
const uploadAvatarAtom = appRuntime
  .fn(
    Effect.fn("AuthenticationProvider.uploadAvatar")(function* ({
      file,
      queryClient,
    }: {
      readonly file: File
      readonly queryClient: QueryClient
    }) {
      const image = yield* attempt(() => uploadManagedAvatar(file))
      yield* invalidateAvatarQueries(queryClient)
      return image
    }),
  )
  .pipe(Atom.keepAlive)

/** Deletes the managed avatar. Better Auth UI reports a failure. */
const deleteAvatarAtom = appRuntime
  .fn(
    Effect.fn("AuthenticationProvider.deleteAvatar")(function* (queryClient: QueryClient) {
      yield* attempt(removeManagedAvatar)
      yield* invalidateAvatarQueries(queryClient)
    }),
  )
  .pipe(Atom.keepAlive)

export function AuthenticationProvider({
  children,
  queryClient,
  turnstileSiteKey,
  accountActivity,
}: PropsWithChildren<{
  readonly queryClient: QueryClient
  readonly turnstileSiteKey?: string
  readonly accountActivity: boolean
}>) {
  const navigate = useNavigate()
  const router = useRouter()
  const uploadAvatar = useAtomSet(uploadAvatarAtom, { mode: "promise" })
  const deleteAvatar = useAtomSet(deleteAvatarAtom, { mode: "promise" })

  return (
    <AuthProvider
      authClient={authClient}
      queryClient={queryClient}
      Link={RouterLink}
      navigate={({ to, replace }) => {
        void navigate({ to: withAuthReturnRedirect(to, router.state.location), replace })
      }}
      redirectTo="/"
      socialSignInMode="popup"
      avatar={{
        extension: "inherit",
        resize: preserveAvatarSource,
        upload: (file) => uploadAvatar({ file, queryClient }),
        delete: () => deleteAvatar(queryClient),
      }}
      emailAndPassword={{
        enabled: true,
        confirmPassword: true,
        forgotPassword: true,
        minPasswordLength: MIN_PASSWORD_LENGTH,
        maxPasswordLength: MAX_PASSWORD_LENGTH,
        name: true,
        rememberMe: true,
        requireEmailVerification: true,
      }}
      basePaths={{ admin: "/admin", auth: "/auth", settings: "/settings" }}
      localization={authLocalization}
      plugins={createAuthenticationPlugins({ turnstileSiteKey, accountActivity })}
    >
      {children}
    </AuthProvider>
  )
}
