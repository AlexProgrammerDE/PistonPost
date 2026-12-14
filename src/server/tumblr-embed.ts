import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"

import { parseMarkdownEmbed } from "@/lib/markdown-embeds"

const TUMBLR_OEMBED_ENDPOINT = "https://www.tumblr.com/oembed/1.0"
const MAX_OEMBED_RESPONSE_LENGTH = 32_768
const OEMBED_TIMEOUT_MS = 5000
const tumblrOEmbedSchema = Schema.Struct({ html: Schema.String })

export class TumblrEmbedError extends Schema.TaggedError<
  TumblrEmbedError,
  { readonly brand: unique symbol }
>()("TumblrEmbedError", {
  operation: Schema.Literals(["request", "response", "validate"]),
  status: Schema.NullOr(Schema.Finite),
}) {}

type TumblrEmbedInput = {
  readonly url: string
}

function validatedEmbedHref(html: string, postId: string) {
  const match = /\bdata-href=(?:"([^"]+)"|'([^']+)')/u.exec(html)
  const value = match?.[1] ?? match?.[2]
  if (!value || !URL.canParse(value)) return null

  const url = new URL(value)
  const segments = url.pathname.split("/").filter(Boolean)
  if (
    url.protocol !== "https:" ||
    url.hostname !== "embed.tumblr.com" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    segments[0] !== "embed" ||
    segments[1] !== "post" ||
    !segments[2] ||
    !/^[A-Za-z0-9:_-]+$/u.test(segments[2]) ||
    segments[3] !== postId ||
    !segments[4] ||
    !/^v\d+$/u.test(segments[4]) ||
    segments.length !== 5
  ) {
    return null
  }
  return url.toString()
}

export const resolveTumblrEmbedHref = Effect.fn("resolveTumblrEmbedHref")(function* (
  input: TumblrEmbedInput,
) {
  const embed = parseMarkdownEmbed(input.url)
  if (embed?.provider !== "tumblr") {
    return yield* TumblrEmbedError.make({ operation: "validate", status: null })
  }

  const endpoint = new URL(TUMBLR_OEMBED_ENDPOINT)
  endpoint.searchParams.set("url", embed.url)
  // One deadline covers the request and the body. Closing the scope aborts both.
  const { status, responseText } = yield* Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient.pipe(Effect.map(HttpClient.withScope))
    const response = yield* client
      .execute(HttpClientRequest.get(endpoint).pipe(HttpClientRequest.acceptJson))
      .pipe(Effect.mapError(() => TumblrEmbedError.make({ operation: "request", status: null })))
    if (response.status < 200 || response.status >= 300) {
      return yield* TumblrEmbedError.make({ operation: "request", status: response.status })
    }
    const text = yield* response.text.pipe(
      Effect.mapError(() =>
        TumblrEmbedError.make({ operation: "response", status: response.status }),
      ),
    )
    return { status: response.status, responseText: text }
  }).pipe(
    Effect.timeoutOrElse({
      duration: OEMBED_TIMEOUT_MS,
      orElse: () => Effect.fail(TumblrEmbedError.make({ operation: "request", status: null })),
    }),
    Effect.scoped,
  )
  if (responseText.length > MAX_OEMBED_RESPONSE_LENGTH) {
    return yield* TumblrEmbedError.make({ operation: "response", status })
  }

  const body = yield* Schema.decodeEffect(Schema.fromJsonString(tumblrOEmbedSchema))(
    responseText,
  ).pipe(Effect.mapError(() => TumblrEmbedError.make({ operation: "response", status })))
  const href = validatedEmbedHref(body.html, embed.postId)
  if (!href) {
    return yield* TumblrEmbedError.make({ operation: "validate", status })
  }
  return href
})
