import { createServerFn } from "@tanstack/react-start"

import { runRequestEffect } from "@/server/request-effect"
import { findRequestSession } from "@/server/request-session"

export const getCurrentSession = createServerFn({ method: "GET" }).handler(({ context }) =>
  runRequestEffect(findRequestSession(context)),
)
