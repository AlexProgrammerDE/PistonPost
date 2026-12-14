import { Crypto, Effect, PlatformError } from "effect"

const webCrypto = Crypto.make({
  randomBytes: (size) => crypto.getRandomValues(new Uint8Array(size)),
  digest: (algorithm, data) =>
    Effect.tryPromise({
      try: () => crypto.subtle.digest(algorithm, Uint8Array.from(data)),
      catch: (cause) =>
        PlatformError.systemError({
          _tag: "Unknown",
          module: "WebCrypto",
          method: "digest",
          cause,
        }),
    }).pipe(Effect.map((bytes) => new Uint8Array(bytes))),
})

export const randomUuid = webCrypto.randomUUIDv4.pipe(Effect.orDie)
