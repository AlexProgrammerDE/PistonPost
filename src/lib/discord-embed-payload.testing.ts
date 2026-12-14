import { Result, Schema } from "effect"

// StructWithRest keeps the fields the schema does not name, so tests can compare whole parts.
const rest = [Schema.Record(Schema.String, Schema.Unknown)] as const

const discordComponentSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Finite,
    content: Schema.optional(Schema.String),
    items: Schema.StructWithRest(
      Schema.Struct({
        media: Schema.StructWithRest(Schema.Struct({ url: Schema.String }), rest),
      }),
      rest,
    ).pipe(Schema.Array, Schema.optional),
    components: Schema.StructWithRest(
      Schema.Struct({ url: Schema.optional(Schema.String) }),
      rest,
    ).pipe(Schema.Array, Schema.optional),
  }),
  rest,
)

const discordEmbedPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    component: Schema.Struct({
      type: Schema.Finite,
      components: Schema.Array(discordComponentSchema),
    }),
  }),
)

const decodeDiscordEmbedPayload = Schema.decodeResult(discordEmbedPayloadSchema)

/** Parses the JSON that discordEmbedScript serializes for Discord component embeds. */
export const parseDiscordEmbedPayload = (value: string) =>
  Result.getOrThrow(decodeDiscordEmbedPayload(value))
