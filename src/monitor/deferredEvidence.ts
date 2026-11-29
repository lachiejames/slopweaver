/**
 * The seams that keep a source's deferred evidence (`MonitorObservation.afterActions`, `./types.ts`) LAST:
 * collection holds each effect unrun, and the pass runs them only once every card action has returned — or, when its
 * caller hands it a {@link DeferredEvidenceHolder}, holds them for the caller to run later still.
 *
 * The holder exists for a FIRED `monitor check`, which runs the evidence only once its whole pass has returned and
 * the fired-pass lock is released (`../cli/commands/monitor/checkFiredLock.ts`). Run under the lock, the onset capture's `log`
 * read held it for up to its 120 s bound while a second fired pass gave up after about 30 s and posted nothing
 * (`./firedPassLock.ts`).
 *
 * A pass that throws runs none of it and holds none of it. Running it on the way out of a throw would start
 * evidence while a card the pass meant to write is not written, which is the ordering this exists to keep; the
 * capture is idempotent per pid, so the next pass that completes takes it.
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

/** Deferred evidence a pass handed back unrun, for its caller to run once its own later work is done. */
export interface DeferredEvidenceHolder {
  /** Append a pass's effects, in the order they are given, behind any already held. */
  readonly hold: (options: { effects: readonly (() => void)[] }) => void;
  /** Run every held effect once, in the order held, synchronously; a throw goes on and runs no later effect. */
  readonly run: () => void;
}

/**
 * A holder that keeps every effect it is handed, unrun, until {@link DeferredEvidenceHolder.run}. Each effect runs at
 * most once: `run` empties the holder before it runs what it held.
 *
 * @returns an empty holder
 */
export function createDeferredEvidenceHolder(): DeferredEvidenceHolder {
  const held: (() => void)[] = [];
  return {
    hold: ({ effects }) => {
      held.push(...effects);
    },
    run: () => {
      const due = held.splice(0, held.length);
      for (const effect of due) {
        effect();
      }
    },
  };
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
 * Do every card action, then — only once they have all returned — every deferred evidence effect, in order: run
 * here with no holder, or handed to the holder unrun when there is one. Actions that throw run no evidence, hold
 * none, and the throw goes on.
 *
 * @param observations what the pass collected, their deferred evidence not yet run
 * @param act the pass's card actions, posting, settling and refusing for every reading
 * @param evidenceHolder where the evidence goes unrun for the caller to run later; absent, it runs here
 * @returns what `act` returned
 */
export async function actThenEvidence<T>({
  observations,
  act,
  evidenceHolder,
}: {
  observations: readonly MonitorObservation[];
  act: () => Promise<T>;
  evidenceHolder?: DeferredEvidenceHolder | undefined;
}): Promise<T> {
  const acted = await act();
  const effects = observations.flatMap(({ afterActions }) => (afterActions === undefined ? [] : [afterActions]));
  if (evidenceHolder === undefined) {
    for (const effect of effects) {
      effect();
    }
    return acted;
  }
  evidenceHolder.hold({ effects });
  return acted;
}
