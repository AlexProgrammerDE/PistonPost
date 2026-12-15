import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Layer, Path } from "effect"

/**
 * `FileSystem` and `Path` for tests. `NodeServices.layer` does not load here: the lockfile
 * resolves `@effect/platform-node-shared` to a release that needs a newer `effect`.
 */
export const fileSystemLayer = Layer.mergeAll(NodeFileSystem.layer, Path.layer)
