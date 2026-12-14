import { afterAll, describe, expect, spyOn } from "bun:test"

import * as Effect from "effect/Effect"
import { AtomRegistry } from "effect/reactivity"

import { tumblrEmbedAtom } from "@/lib/tumblr-embed-atom"
import * as externalEmbeds from "@/server/external-embeds"
import { effectTest } from "@/tests/effect-test"

const getTumblrEmbed = spyOn(externalEmbeds, "getTumblrEmbed")

describe("tumblrEmbedAtom", () => {
  afterAll(() => {
    getTumblrEmbed.mockRestore()
  })

  effectTest("falls back to the unavailable state when the lookup fails", () =>
    Effect.gen(function* () {
      getTumblrEmbed.mockRejectedValue(new Error("Network error"))
      const url = "https://example.tumblr.com/post/1"

      const result = yield* AtomRegistry.getResult(AtomRegistry.make(), tumblrEmbedAtom(url))

      expect(result).toEqual({ status: "unavailable" })
      expect(getTumblrEmbed).toHaveBeenCalledWith({ data: { url } })
    }),
  )
})
