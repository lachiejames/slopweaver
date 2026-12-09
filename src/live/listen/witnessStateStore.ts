/**
 * Durable I/O for the witnessed-thread snapshot — the `slack-witness-state` row of `singleton_register` — and the one
 * stateful object the listener holds it through. `./witnessState.ts` stays pure.
 *
 * The snapshot survives a reconnect AND a restart: a thread Helpbot was tagged in yesterday is still read today by a
 * listener that was not running when the tag landed. Three read outcomes, never collapsed: no row (a fresh install —
 * nothing witnessed yet), a store that cannot be reached, and a row that will not decode. The last two refuse listen
 * start rather than quietly forgetting every witnessed thread.
 *
 * The listener is the sole writer, and the gate holds the revision it last wrote: each save is a compare-and-set from it.
 * A conflict means a second listener wrote, so the gate refuses to answer rather than overwrite — never retried.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { type WitnessStateError, WitnessStateErrors } from "./witnessErrors.js";
import {
  emptyWitnessState,
  observeWitnessMessage,
  pruneWitnessState,
  type WitnessObservation,
  type WitnessState,
  type WitnessVerdict,
} from "./witnessState.js";
import { decodeWitnessState } from "./witnessStateDecode.js";
import { readRetiredWitnessState } from "./witnessStateHomeImport.js";

export { parseWitnessState } from "./witnessStateDecode.js";

/** The snapshot as it stands, with the revision the next save pins to. */
interface WitnessStateRead {
  /** `undefined` when nothing was ever witnessed. */
  readonly state: WitnessState | undefined;
  /** `undefined` when no row backs the state. */
  readonly revision: number | undefined;
}

/** The witnessed-thread snapshot: read it with its revision, save it by one compare-and-set. */
export interface WitnessStatePort {
  readonly read: (request: { readonly home: string }) => Promise<Result<WitnessStateRead, WitnessStateError>>;
  readonly save: (request: {
    readonly home: string;
    readonly state: WitnessState;
    readonly expectedRevision: number | undefined;
  }) => Promise<Result<{ readonly revision: number }, WitnessStateError>>;
}

/** The register operations the port is written over. */
export type WitnessStateRegister = SingletonRegisterOperations<WitnessState, WitnessStateError>;

/**
 * The port over whichever register operations it is handed.
 *
 * @param register the `slack-witness-state` register's read and compare-and-set
 * @returns the port
 */
export function witnessStatePortOver({ register }: { register: WitnessStateRegister }): WitnessStatePort {
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      let revision: number | undefined;
      if (read.value.revision !== null) {
        revision = read.value.revision;
      }
      return ok({ revision, state: read.value.document });
    },
    save: async ({ home, state, expectedRevision }) => {
      let pinned: number | null = null;
      if (expectedRevision !== undefined) {
        pinned = expectedRevision;
      }
      const written = await register.compareAndSet({ document: state, expectedRevision: pinned, home });
      return written.isErr() ? err(written.error) : ok({ revision: written.value.revision });
    },
  };
}

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function witnessStateDomainSeams(): {
  readonly decodeStored: ({ value }: { value: unknown }) => Result<WitnessState, WitnessStateError>;
  readonly errors: {
    readonly revisionConflict: typeof WitnessStateErrors.revisionConflict;
    readonly storeUnavailable: typeof WitnessStateErrors.storeUnavailable;
  };
  readonly readImport: ({ home }: { home: string }) => ReturnType<typeof readRetiredWitnessState>;
} {
  return {
    decodeStored: ({ value }) => decodeWitnessState({ source: "store:slack-witness-state", value }),
    errors: {
      revisionConflict: WitnessStateErrors.revisionConflict,
      storeUnavailable: WitnessStateErrors.storeUnavailable,
    },
    readImport: readRetiredWitnessState,
  };
}

/**
 * The production port: the store the home selects, the retired file imported once.
 *
 * @returns the port the listener's witness wiring is handed
 */
export function witnessStatePort(): WitnessStatePort {
  return witnessStatePortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...witnessStateDomainSeams(), id: "slack-witness-state" }),
    }),
  });
}

/** The listener's handle on the snapshot: judge one message, persisting what changed before answering. */
export interface WitnessGate {
  observe(args: {
    observation: WitnessObservation;
    handOff: boolean;
  }): Promise<Result<WitnessVerdict, WitnessStateError>>;
}

/**
 * A gate over an initial snapshot, its revision, a clock and a save edge — the whole gate, with its two effects
 * injected so a test drives it in memory.
 *
 * Persist-then-answer: a verdict is returned only after its snapshot saved, and a failed save leaves the in-memory
 * snapshot and revision where the store is, so what this process believes and what a restart reads never part.
 *
 * @param initial the snapshot to start from
 * @param revision the revision the first save pins to
 * @param now the clock, epoch ms
 * @param save persists a changed snapshot by compare-and-set from the revision it is given
 * @returns the gate
 */
export function witnessGateOver({
  initial,
  revision,
  now,
  save,
}: {
  initial: WitnessState;
  revision: number | undefined;
  now: () => number;
  save: (args: {
    state: WitnessState;
    expectedRevision: number | undefined;
  }) => Promise<Result<{ readonly revision: number }, WitnessStateError>>;
}): WitnessGate {
  let current = initial;
  let pinned = revision;
  return {
    observe: async ({ handOff, observation }) => {
      const nowMs = now();
      const step = observeWitnessMessage({ handOff, nowMs, observation, state: current });
      if (step.verdict.kind === "inactive") {
        return ok(step.verdict);
      }
      const next = pruneWitnessState({ nowMs, state: step.state });
      const saved = await save({ expectedRevision: pinned, state: next });
      if (saved.isErr()) {
        return err(saved.error);
      }
      current = next;
      pinned = saved.value.revision;
      return ok(step.verdict);
    },
  };
}

/**
 * Open the live gate: read the snapshot (refusing an unreachable store or a corrupt row), on the wall clock, saving to
 * the store.
 *
 * @param state the witnessed-thread snapshot port
 * @param home the state home
 * @returns the gate, or why the snapshot could not be trusted
 */
export async function openWitnessGate({
  state,
  home,
}: {
  state: WitnessStatePort;
  home: string;
}): Promise<Result<WitnessGate, WitnessStateError>> {
  const read = await state.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  let initial = emptyWitnessState();
  if (read.value.state !== undefined) {
    initial = read.value.state;
  }
  return ok(
    witnessGateOver({
      initial,
      now: () => Date.now(),
      revision: read.value.revision,
      save: ({ state: next, expectedRevision }) => state.save({ expectedRevision, home, state: next }),
    }),
  );
}
