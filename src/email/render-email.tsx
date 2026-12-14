import { render } from "@react-email/render"
import { Effect, Schema } from "effect"

import { AuthenticationEmail, type EmailContent, type RenderedEmail } from "./email"

/**
 * Collapses a subject to one line. Post titles and display names can contain line breaks, and a
 * line break in a subject header is invalid at best and header injection at worst.
 */
export function singleLineSubject(subject: string) {
  return subject.replaceAll(/[\s\p{Cc}]+/gu, " ").trim()
}

/** The email could not be rendered. */
export class EmailRenderError extends Schema.TaggedError<
  EmailRenderError,
  { readonly brand: unique symbol }
>()("EmailRenderError", {
  message: Schema.String,
}) {}

function renderMarkup(run: () => Promise<string>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      EmailRenderError.make({
        message: cause instanceof Error ? cause.message : "Email rendering failed.",
      }),
  })
}

/** Renders the HTML and plain text versions of an email. */
export const renderEmail = Effect.fn("Email.render")(function* (content: EmailContent) {
  const element = <AuthenticationEmail content={content} />
  const [html, text] = yield* Effect.all(
    [renderMarkup(() => render(element)), renderMarkup(() => render(element, { plainText: true }))],
    { concurrency: "unbounded" },
  )
  const rendered: RenderedEmail = { subject: singleLineSubject(content.subject), html, text }
  return rendered
})
