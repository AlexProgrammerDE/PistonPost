import { KeyValueStore } from "effect/persistence"

/**
 * Reaches `localStorage` on each call instead of once. Reading it can throw where storage is
 * disabled, and it is missing during server rendering, so each operation fails on its own instead
 * of the whole runtime.
 */
const lazyLocalStorage: Storage = {
  get length() {
    return localStorage.length
  },
  clear: () => {
    localStorage.clear()
  },
  getItem: (key) => localStorage.getItem(key),
  key: (index) => localStorage.key(index),
  removeItem: (key) => {
    localStorage.removeItem(key)
  },
  setItem: (key, value) => {
    localStorage.setItem(key, value)
  },
}

/** This browser's `localStorage` as a `KeyValueStore`. */
export const deviceStorageLayer = KeyValueStore.layerStorage(() => lazyLocalStorage)
