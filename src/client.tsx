import { StartClient } from "@tanstack/react-start/client"
import { StrictMode } from "react"
import { hydrateRoot } from "react-dom/client"

import { recoverPreload } from "./preload-recovery"

globalThis.addEventListener("vite:preloadError", (event) => {
  recoverPreload(event, globalThis, performance.timeOrigin + event.timeStamp)
})

hydrateRoot(
  document,
  <StrictMode>
    <StartClient />
  </StrictMode>,
)
