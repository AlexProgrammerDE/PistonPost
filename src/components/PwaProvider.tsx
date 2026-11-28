import { useSession } from "@better-auth-ui/react"
import { useEffect, useState, type PropsWithChildren } from "react"

import { authClient } from "@/auth/client"
import { FileLaunchHandler } from "@/components/FileLaunchHandler"
import { PwaContext, type InstallPrompt, type InstallState } from "@/lib/pwa/app-installation"
import { knownLocalAccount } from "@/lib/pwa/local-account"
import { reconcileDraftAccount } from "@/lib/pwa/local-draft"
import { reconcileLocalAccount } from "@/lib/pwa/local-store"
import { registerAppWorker } from "@/lib/pwa/registration"

function isInstallPrompt(event: Event): event is InstallPrompt {
  return "prompt" in event && typeof event.prompt === "function"
}

export function PwaProvider({ children }: PropsWithChildren) {
  const session = useSession(authClient)
  const localAccount = knownLocalAccount(session)
  const [installation, setInstallation] = useState<InstallState>({ installed: false, prompt: null })

  useEffect(() => {
    const display = globalThis.matchMedia("(display-mode: standalone)")
    const update = () => {
      setInstallation((state) => ({
        ...state,
        installed: display.matches || ("standalone" in navigator && navigator.standalone === true),
      }))
    }
    const beforeInstall = (event: Event) => {
      if (!isInstallPrompt(event)) return
      event.preventDefault()
      setInstallation({ installed: false, prompt: event })
    }
    const installed = () => {
      setInstallation({ installed: true, prompt: null })
    }
    update()
    display.addEventListener("change", update)
    globalThis.addEventListener("beforeinstallprompt", beforeInstall)
    globalThis.addEventListener("appinstalled", installed)
    return () => {
      display.removeEventListener("change", update)
      globalThis.removeEventListener("beforeinstallprompt", beforeInstall)
      globalThis.removeEventListener("appinstalled", installed)
    }
  }, [])

  useEffect(() => {
    if (!globalThis.isSecureContext || !("serviceWorker" in navigator)) return undefined
    const seen = () => {
      if (document.visibilityState !== "visible") return
      if ("clearAppBadge" in navigator) void navigator.clearAppBadge().catch(() => undefined)
    }
    void registerAppWorker()
      .then(seen)
      .catch(() => undefined)
    seen()
    document.addEventListener("visibilitychange", seen)
    navigator.serviceWorker.addEventListener("controllerchange", seen)
    return () => {
      document.removeEventListener("visibilitychange", seen)
      navigator.serviceWorker.removeEventListener("controllerchange", seen)
    }
  }, [])

  useEffect(() => {
    if (localAccount === undefined) return
    try {
      reconcileDraftAccount(localAccount)
    } catch {
      /* Composing still works without local storage. */
    }
    void reconcileLocalAccount(localAccount).catch(() => undefined)
    if (!localAccount && "clearAppBadge" in navigator)
      void navigator.clearAppBadge().catch(() => undefined)
  }, [localAccount])

  return (
    <PwaContext value={installation}>
      <FileLaunchHandler />
      {children}
    </PwaContext>
  )
}
