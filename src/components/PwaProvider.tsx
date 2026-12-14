import { useSession } from "@better-auth-ui/react"
import { useAtomSet } from "@effect/atom-react"
import { useEffect, useState, type PropsWithChildren } from "react"

import { authClient } from "@/auth/client"
import { FileLaunchHandler } from "@/components/FileLaunchHandler"
import { PwaContext, type InstallPrompt, type InstallState } from "@/lib/pwa/app-installation"
import { knownLocalAccount } from "@/lib/pwa/local-account"
import {
  clearSeenBadgeAtom,
  reconcileLocalAccountAtom,
  registerAppWorkerAtom,
} from "@/lib/pwa/pwa-atoms"

function isInstallPrompt(event: Event): event is InstallPrompt {
  return "prompt" in event && typeof event.prompt === "function"
}

export function PwaProvider({ children }: PropsWithChildren) {
  const session = useSession(authClient)
  const localAccount = knownLocalAccount(session)
  const [installation, setInstallation] = useState<InstallState>({ installed: false, prompt: null })
  const registerWorker = useAtomSet(registerAppWorkerAtom)
  const clearSeenBadge = useAtomSet(clearSeenBadgeAtom)
  const reconcileAccount = useAtomSet(reconcileLocalAccountAtom)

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
      clearSeenBadge()
    }
    registerWorker()
    seen()
    document.addEventListener("visibilitychange", seen)
    navigator.serviceWorker.addEventListener("controllerchange", seen)
    return () => {
      document.removeEventListener("visibilitychange", seen)
      navigator.serviceWorker.removeEventListener("controllerchange", seen)
    }
  }, [clearSeenBadge, registerWorker])

  useEffect(() => {
    if (localAccount === undefined) return
    reconcileAccount(localAccount)
  }, [localAccount, reconcileAccount])

  return (
    <PwaContext value={installation}>
      <FileLaunchHandler />
      {children}
    </PwaContext>
  )
}
