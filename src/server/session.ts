import { createServerFn } from "@tanstack/react-start"

import { effectHandler } from "@/server/request-effect"
import { findRequestSession } from "@/server/request-session"

export const getCurrentSession = createServerFn({ method: "GET" }).handler(
  effectHandler(({ context }) => findRequestSession(context)),
)
