import { Clock, Stream } from "effect"
import { Atom } from "effect/reactivity"

/**
 * The current time in epoch milliseconds. It ticks every 30 seconds while a component reads it and
 * stops when none does. The server and the first client render have no time yet, so they match.
 */
export const nowAtom = Atom.make(
  Stream.tick("30 seconds").pipe(Stream.mapEffect(() => Clock.currentTimeMillis)),
).pipe(Atom.withServerValueInitial)
