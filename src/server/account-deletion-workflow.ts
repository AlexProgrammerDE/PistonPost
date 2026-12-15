import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from "cloudflare:workers"
import { inArray } from "drizzle-orm"
import { Effect, FiberSet, Layer } from "effect"

import { createD1Database } from "@/db/d1-database"
import { Database } from "@/db/database-service"
import * as schema from "@/db/schema"
import { runEffectBoundary } from "@/lib/effect-boundary"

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
    // Every step of this run shares one D1 session.
    const database = createD1Database(this.env.DB)
    return Layer.mergeAll(
      accountDeletionStoreLayer((job) => this.env.JOBS.send(job)).pipe(
        Layer.provide(Database.fromClient(database)),
      ),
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
    const layer = this.services()
    return runEffectBoundary(
      Effect.gen(function* () {
        const services = yield* Layer.build(layer)
        // WorkflowStep.do runs and retries a Promise-returning callback. Each attempt runs on this
        // program's runtime with the services built above.
        const runPromise = yield* FiberSet.makeRuntimePromise()
        const runStep = <A extends Rpc.Serializable<A>, E>(
          name: string,
          config: WorkflowStepConfig | undefined,
          effect: Effect.Effect<A, E, Layer.Success<typeof layer>>,
        ) => {
          const callback = () => runPromise(effect.pipe(Effect.provideContext(services)))
          return Effect.promise(() =>
            config === undefined ? step.do(name, callback) : step.do(name, config, callback),
          )
        }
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
      }).pipe(Effect.scoped),
    )
  }
}
