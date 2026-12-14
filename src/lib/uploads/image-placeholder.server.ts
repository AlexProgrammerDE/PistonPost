import { getDominantColor, rgbColorToCssString } from "@unpic/placeholder"
import { Effect } from "effect"
import { decode } from "fast-png"

import { bindingOperation, OperationError } from "@/server/operation"

const OPERATION = "image-upload.placeholder"

/** The dominant color of an image, for its loading background. Null when the image has no opaque one. */
export const createImagePlaceholder = Effect.fn("ImagePlaceholder.create")(function* (
  images: ImagesBinding,
  bytes: ArrayBuffer,
) {
  // Only decode the tiny PNG produced by Images, never the full user upload.
  const thumbnail = yield* bindingOperation(OPERATION, () =>
    images
      .input(new Blob([bytes]).stream())
      .transform({ width: 16, height: 16, fit: "scale-down" })
      .output({ format: "image/png", anim: false }),
  )
  const png = yield* bindingOperation(OPERATION, () => thumbnail.response().arrayBuffer())
  return yield* Effect.try({
    try: () => placeholderColorFromPng(png),
    catch: (cause) => OperationError.make({ operation: OPERATION, cause }),
  })
})

export function placeholderColorFromPng(bytes: ArrayBuffer | Uint8Array) {
  const png = decode(bytes)
  if (png.depth !== 8 || png.palette || png.transparency) return null
  if (png.channels !== 3 && png.channels !== 4) return null

  const pixels = new Uint8ClampedArray(png.width * png.height * 4)
  for (let index = 0; index < png.width * png.height; index++) {
    const offset = index * png.channels
    const red = png.data[offset]
    const green = png.data[offset + 1]
    const blue = png.data[offset + 2]
    const alpha = png.channels === 4 ? png.data[offset + 3] : 255
    if (red === undefined || green === undefined || blue === undefined || alpha !== 255) return null
    pixels.set([red, green, blue, alpha], index * 4)
  }
  return rgbColorToCssString(getDominantColor(pixels))
}
