import { authQueryKeys, ensureSession } from "@better-auth-ui/core"
import type { QueryClient } from "@tanstack/react-query"
import {
  Link,
  Outlet,
  createFileRoute,
  redirect,
  rootRouteId,
  useLoaderData,
  useLocation,
} from "@tanstack/react-router"
import { createIsomorphicFn } from "@tanstack/react-start"
import { Effect } from "effect"
import { Activity, Bell, KeyRound, ShieldCheck, UserRound } from "lucide-react"

import { authClient } from "@/auth/client"
import { SettingsLayoutSkeleton } from "@/components/LoadingStates"
import { readingPageClassName } from "@/lib/page-layout"
import { runRouteEffect } from "@/lib/route-effect"
import { getVisibleSettingsViews } from "@/lib/settings-views"
import { getCurrentSession } from "@/server/session"

const ensureSettingsSession = createIsomorphicFn()
  .server((queryClient: QueryClient) =>
    // oxlint-disable-next-line typescript/no-deprecated -- RouterQueryClient overrides ensureQueryData to stop loader retries; query() would skip that policy.
    queryClient.ensureQueryData({
      queryKey: authQueryKeys.session,
      queryFn: () => getCurrentSession(),
    }),
  )
  .client((queryClient) => ensureSession(queryClient, authClient))

export const Route = createFileRoute("/settings")({
  beforeLoad: ({ context: { queryClient }, location }) =>
    runRouteEffect(
      Effect.gen(function* () {
        const session = yield* Effect.promise(() => ensureSettingsSession(queryClient))
        if (!session) {
          return yield* Effect.fail(
            redirect({
              to: "/auth/$authView",
              params: { authView: "sign-in" },
              search: { redirectTo: location.href },
            }),
          )
        }
        return { session }
      }),
    ),
  head: () => ({ meta: [{ name: "robots", content: "noindex, nofollow" }] }),
  component: SettingsLayout,
  pendingComponent: SettingsLayoutSkeleton,
})

// The tab row scrolls sideways on phones, so bring the current tab into view.
function keepTabVisible(node: HTMLAnchorElement | null) {
  node?.scrollIntoView({ block: "nearest", inline: "nearest" })
}

function SettingsLayout() {
  const location = useLocation()
  const { accountActivity } = useLoaderData({ from: rootRouteId })

  return (
    <main className={readingPageClassName}>
      <header className="mb-8 border-b pb-6">
        <h1 className="font-heading text-3xl font-bold tracking-tight">Account settings</h1>
        <p className="mt-2 max-w-2xl text-sm/6 text-muted-foreground">
          Manage your profile, sign-in details, notifications, and account security.
        </p>
      </header>
      <nav
        className="-mx-4 mb-8 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0"
        aria-label="Account settings"
      >
        {getVisibleSettingsViews(accountActivity).map((view) => {
          const active = location.pathname.endsWith(`/${view.value}`)
          const ViewIcon =
            view.value === "profile"
              ? UserRound
              : view.value === "activity"
                ? Activity
                : view.value === "notifications"
                  ? Bell
                  : view.value === "security"
                    ? ShieldCheck
                    : KeyRound
          return (
            <Link
              key={view.value}
              to="/settings/$settingsView"
              params={{ settingsView: view.value }}
              aria-current={active ? "page" : undefined}
              ref={active ? keepTabVisible : undefined}
              className="inline-flex shrink-0 items-center gap-1.5 border-b-2 border-transparent p-3 text-sm font-medium whitespace-nowrap text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground"
            >
              <ViewIcon aria-hidden="true" className="size-4" />
              {view.label}
            </Link>
          )
        })}
      </nav>
      <div data-view-transition-settings-panel>
        <Outlet />
      </div>
    </main>
  )
}
