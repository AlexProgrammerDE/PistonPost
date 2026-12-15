import { SecureRandom } from "effect/crypto"

const secureRandom = SecureRandom.make((size) => crypto.getRandomValues(new Uint8Array(size)))

export const randomUuid = secureRandom.uuidV4()
