import { FetchHttpClient } from "effect/http"
import { Atom } from "effect/reactivity"

/**
 * The shared Effect runtime for React code. Function atoms built with `appRuntime.fn` run their
 * effects here, so components never run effects themselves. The layer holds app-wide services, such
 * as the browser HTTP client.
 * Tests can replace it with `initialValues: [[appRuntime.layer, layer]]`.
 */
export const appRuntime = Atom.runtime(FetchHttpClient.layer)
