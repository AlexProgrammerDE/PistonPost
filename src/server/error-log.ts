import { Console, Result } from "effect"

import { encodeJsonText } from "@/lib/json-text"

/** Writes one structured error line to Workers Logs, which collects console output. */
export function logError(event: string, fields: Readonly<Record<string, unknown>> = {}) {
  const entry = encodeJsonText({ level: "error", event, ...fields })
  return Console.error(
    Result.isSuccess(entry)
      ? entry.success
      : '{"level":"error","event":"log-serialization-failed"}',
  )
}
