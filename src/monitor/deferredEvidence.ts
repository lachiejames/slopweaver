/**
 * The two seams that keep a source's deferred evidence (`MonitorObservation.afterActions`, `./types.ts`) LAST:
 * collection holds each effect unrun, and the pass runs them only once every card action has returned.
 *
 * A pass that throws runs none of it. Running it on the way out of a throw would start evidence while a card the
 * pass meant to write is not written, which is the ordering this exists to keep; the capture is idempotent per pid,
 * so the next pass that completes takes it.
 */
import type { MonitorId, MonitorObservation, MonitorReading } from "./types.js";

/**
 * One monitor's read, a thunk, so a pass for one monitor reads only that monitor's source. A source that defers
 * evidence answers a {@link MonitorObservation}; every other answers its bare reading.
 */
export interface MonitorRead {
  readonly id: MonitorId;
  readonly read: () => MonitorReading | MonitorObservation | Promise<MonitorReading | MonitorObservation>;
}

/**
 * Run the selected reads one at a time, in the registry's order, and hold each answer as an observation whose
 * deferred effect has NOT run. A read that throws ends collection, and nothing collected runs its evidence.
 *
 * @param reads every monitor's read, in the registry's order
 * @param only the one monitor to run, or absent for all of them
 * @returns one observation per monitor run, its deferred evidence not yet run
 */
export async function observeInOrder({
  reads,
  only,
}: {
  reads: readonly MonitorRead[];
  only: MonitorId | undefined;
}): Promise<readonly MonitorObservation[]> {
  const observations: MonitorObservation[] = [];
  for (const entry of reads.filter((candidate) => only === undefined || candidate.id === only)) {
    const answer = await entry.read();
    if ("reading" in answer) {
      observations.push(answer);
    } else {
      observations.push({ reading: answer });
    }
  }
  return observations;
}

/**
 * Do every card action, then — only once they have all returned — every deferred evidence effect, in order. Actions
 * that throw run no evidence, and the throw goes on.
 *
 * @param observations what the pass collected, their deferred evidence not yet run
 * @param act the pass's card actions, posting, settling and refusing for every reading
 * @returns what `act` returned
 */
export async function actThenEvidence<T>({
  observations,
  act,
}: {
  observations: readonly MonitorObservation[];
  act: () => Promise<T>;
}): Promise<T> {
  const acted = await act();
  for (const { afterActions } of observations) {
    afterActions?.();
  }
  return acted;
}
