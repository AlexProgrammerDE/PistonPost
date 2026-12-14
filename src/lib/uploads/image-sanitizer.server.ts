import { Effect } from "effect"

import { bindingOperation, OperationError } from "@/server/operation"

import initImageSanitizer, {
  sanitize_image,
} from "./image-sanitizer-wasm/pistonpost_image_sanitizer"
import imageSanitizerModule from "./image-sanitizer-wasm/pistonpost_image_sanitizer_bg.wasm?module"

const sanitizerReady = initImageSanitizer({ module_or_path: imageSanitizerModule })

function bytesEqual(first: Uint8Array, second: Uint8Array) {
  if (first.byteLength !== second.byteLength) return false
  return first.every((byte, index) => byte === second[index])
}

/** Whether the sanitizer leaves the image unchanged. A sanitizer failure counts as not sanitized. */
export function isSanitizedImage(bytes: ArrayBuffer, mimeType: string) {
  return bindingOperation("image-upload.sanitized", () => sanitizerReady).pipe(
    Effect.andThen(
      Effect.try({
        try: () => {
          const input = new Uint8Array(bytes)
          return bytesEqual(input, sanitize_image(input, mimeType))
        },
        catch: (cause) => OperationError.make({ operation: "image-upload.sanitized", cause }),
      }),
    ),
    Effect.orElseSucceed(() => false),
  )
}
