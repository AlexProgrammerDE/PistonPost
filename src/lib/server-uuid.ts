import { Crypto, Effect, PlatformError } from "effect"

const webCrypto = Crypto.make({
  randomBytes: (size) => crypto.getRandomValues(new Uint8Array(size)),
  digest: (algorithm, data) =>
    Effect.tryPromise({
      try: async () => new Uint8Array(await crypto.subtle.digest(algorithm, Uint8Array.from(data))),
      catch: (cause) =>
        PlatformError.systemError({
          _tag: "Unknown",
          module: "WebCrypto",
          method: "digest",
          cause,
        }),
    }),
})

export const randomUuid = webCrypto.randomUUIDv4.pipe(Effect.orDie)
