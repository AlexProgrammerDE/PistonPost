import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from "cloudflare:workers"
import { inArray } from "drizzle-orm"
import { Effect, Layer } from "effect"

import { createD1Database } from "@/db/d1-database"
import * as schema from "@/db/schema"

import {
  accountDeletionStoreLayer,
  confirmAccountDeleted,
  deleteOwnedAccountMedia,
  scheduleAccountCachePurge,
  verifyAccountPurge,
  type AccountDeletionParams,
} from "./account-deletion-steps"
import { accountMediaPurgeLayer } from "./account-media-purge"

export class AccountDeletionWorkflow extends WorkflowEntrypoint<
  Cloudflare.Env,
  AccountDeletionParams
> {
  private services() {
    const database = createD1Database(this.env.DB)
    return Layer.mergeAll(
      accountDeletionStoreLayer(database, (job) => this.env.JOBS.send(job)),
      accountMediaPurgeLayer({
        deleteR2: (key) => this.env.MEDIA.delete(key),
        deleteStream: (uid) => this.env.STREAM.video(uid).delete(),
        deleteRecord: (id) =>
          database.delete(schema.mediaAssets).where(inArray(schema.mediaAssets.id, [id])),
      }),
    )
  }

  override run(event: Readonly<WorkflowEvent<AccountDeletionParams>>, step: WorkflowStep) {
    const input = event.payload
    const services = this.services()
    // Each step callback is its own runtime boundary because the Workflows runtime retries it.
    const runStep = <A extends Rpc.Serializable<A>, E>(
      name: string,
      config: WorkflowStepConfig | undefined,
      effect: Effect.Effect<A, E, Layer.Success<typeof services>>,
    ) => {
      // oxlint-disable-next-line eslint/no-restricted-properties -- WorkflowStep.do runs and retries a Promise-returning callback.
      const callback = () => Effect.runPromise(effect.pipe(Effect.provide(services)))
      return Effect.promise(() =>
        config === undefined ? step.do(name, callback) : step.do(name, config, callback),
      )
    }
    // oxlint-disable-next-line eslint/no-restricted-properties -- WorkflowEntrypoint.run is the Workflow entry point and must return a Promise.
    return Effect.runPromise(
      Effect.gen(function* () {
        // Better Auth deletes the user row after this instance starts. Wait about ten minutes for it.
        yield* runStep(
          "confirm account deleted",
          { retries: { limit: 6, delay: "10 seconds", backoff: "exponential" } },
          confirmAccountDeleted(input),
        )
        yield* runStep(
          "delete owned media",
          { retries: { limit: 8, delay: "10 seconds", backoff: "exponential" } },
          deleteOwnedAccountMedia(input),
        )
        yield* runStep(
          "schedule cached media purge",
          { retries: { limit: 8, delay: "10 seconds", backoff: "exponential" } },
          scheduleAccountCachePurge(input),
        )
        yield* runStep("verify account purge", undefined, verifyAccountPurge(input))
      }),
    )
  }
}
