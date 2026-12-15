import { Option } from "effect"

/**
 * Parses a URL, relative to `base` when one is given. An invalid URL gives `Option.none()`.
 * `URL.parse` would do the same, but Safari supports it only from version 18.
 */
export const parseUrl = Option.liftThrowable(
  (value: string, base?: string | URL) => new URL(value, base),
)

/** Decodes a URI component. A malformed escape sequence gives `Option.none()`. */
export const decodeUriComponent = Option.liftThrowable((value: string) => decodeURIComponent(value))
