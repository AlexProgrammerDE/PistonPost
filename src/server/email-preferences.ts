import { createServerFn } from "@tanstack/react-start"
import { Effect, Schema } from "effect"

import { databaseClient } from "@/db/database-service"
import { serverFunctionValidator } from "@/lib/server-function-error"
import { readUnsubscribeKeyring } from "@/server/email-config"
import { applyUnsubscribeToken } from "@/server/email-preference-service"
import { effectHandler } from "@/server/request-effect"

export const unsubscribeFromEmail = createServerFn({ method: "POST" })
  .validator(
    serverFunctionValidator(
      Schema.Struct({
        token: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(4096)),
      }),
    ),
  )
  .handler(
    effectHandler(({ context, data }) =>
      Effect.gen(function* () {
        const keyring = yield* readUnsubscribeKeyring(context.env.EMAIL_UNSUBSCRIBE_SECRET)
        const database = yield* databaseClient
        const preference = yield* applyUnsubscribeToken(
          database,
          data.token,
          keyring.verificationKeys,
          "email-link",
        )
        return { unsubscribed: true, preference }
      }),
    ),
  )
