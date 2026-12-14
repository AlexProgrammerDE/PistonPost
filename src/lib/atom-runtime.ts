import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Atom } from "effect/reactivity"

import { deviceStorageLayer } from "@/lib/pwa/device-storage"

/**
 * The shared Effect runtime for React code. Function atoms built with `appRuntime.fn` run their
 * effects here, so components never run effects themselves. The layer holds app-wide services: the
 * browser HTTP client and this device's `localStorage` as a `KeyValueStore`.
 * Tests can replace it with `initialValues: [[appRuntime.layer, layer]]`.
 */
export const appRuntime = Atom.runtime(Layer.mergeAll(FetchHttpClient.layer, deviceStorageLayer))
