import { Console } from "effect"

import { jsonText } from "@/lib/json-text"

/** Writes one structured error line to Workers Logs, which collects console output. */
export function logError(event: string, fields: Readonly<Record<string, unknown>> = {}) {
  return Console.error(jsonText({ level: "error", event, ...fields }))
}
