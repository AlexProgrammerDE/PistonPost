import { Effect } from "effect"

import { createSqliteDatabase } from "@/db/database"
import { testDatabaseLayer } from "@/db/test-database"

import { createAuth } from "./src/auth/server"

const database = createSqliteDatabase()

export const auth = createAuth({
  // Schema generation never runs the hooks. They would use the same SQLite database.
  runPromise: (program) =>
    Effect.runPromise(program.pipe(Effect.provide(testDatabaseLayer(database)))),
  database,
  baseURL: "http://localhost:3000",
  betterAuthInfra: { state: "enabled", apiKey: "schema-generation-only-api-key" },
  secret: "schema-generation-only-secret-at-least-32-characters",
  trustedOrigins: ["http://localhost:3000"],
  turnstileSecret: "1x0000000000000000000000000000000AA",
  production: false,
  isManagedUserAvatar: () => Effect.succeed(false),
  sendEmail: () => Effect.void,
})
