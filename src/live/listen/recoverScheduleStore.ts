/**
 * Durable I/O for the scheduled recovery sweep's cadence state — `recoverSchedule.ts` stays pure, this owns the one row
 * it reads and writes: the `slack-recovery-sweep` row of `singleton_register`.
 *
 * Three read outcomes, not two: no row (never swept — a valid bootstrap state), a store that cannot be reached (never
 * treated as "never swept"), and a row that will not decode (refused rather than silently re-bootstrapped into a full
 * re-scan). Collapsing any of these into another is exactly the defect `readSliceManifest` documents for the same
 * reason — a caller that cannot tell "absent" from "corrupt" will happily widen a five-minute delta scan back into a full
 * workspace crawl without anyone deciding that on purpose.
 *
 * A write is one read of the revision and one compare-and-set, never retried: a conflict means a second sweep moved the
 * cadence first, and the loser refuses rather than overwriting it. `home` is required — the store never reaches for the
 * ambient home.
 */
import { err, ok, type Result } from "../../lib/result.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { parseRecoverySweepState, type RecoverySweepState } from "./recoverSchedule.js";
import { readRetiredRecoverySweep } from "./recoverSweepHomeImport.js";
import { type RecoverySweepStateError, RecoverySweepStateErrors } from "./recoveryErrors.js";

/** The cadence state as it stands, with the revision a write pins to. */
interface RecoverySweepRead {
  /** `undefined` when no sweep has ever run. */
  readonly state: RecoverySweepState | undefined;
  /** `undefined` when no row backs the state. */
  readonly revision: number | undefined;
}

/** The recovery sweep's cadence state: read it with its revision, replace it by one compare-and-set. */
export interface RecoverySweepPort {
  readonly read: (request: { readonly home: string }) => Promise<Result<RecoverySweepRead, RecoverySweepStateError>>;
  readonly write: (request: {
    readonly home: string;
    readonly state: RecoverySweepState;
    readonly expectedRevision: number | undefined;
  }) => Promise<Result<void, RecoverySweepStateError>>;
}

/** The register operations the port is written over. */
export type RecoverySweepRegister = SingletonRegisterOperations<RecoverySweepState, RecoverySweepStateError>;

/**
 * The port over whichever register operations it is handed.
 *
 * @param register the `slack-recovery-sweep` register's read and compare-and-set
 * @returns the port
 */
export function recoverySweepPortOver({ register }: { register: RecoverySweepRegister }): RecoverySweepPort {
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
    write: async ({ home, state, expectedRevision }) => {
      let pinned: number | null = null;
      if (expectedRevision !== undefined) {
        pinned = expectedRevision;
      }
      const written = await register.compareAndSet({ document: state, expectedRevision: pinned, home });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
  };
}

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function recoverySweepDomainSeams(): {
  readonly decodeStored: ({ value }: { value: unknown }) => Result<RecoverySweepState, RecoverySweepStateError>;
  readonly errors: {
    readonly revisionConflict: typeof RecoverySweepStateErrors.revisionConflict;
    readonly storeUnavailable: typeof RecoverySweepStateErrors.storeUnavailable;
  };
  readonly readImport: ({ home }: { home: string }) => ReturnType<typeof readRetiredRecoverySweep>;
} {
  return {
    decodeStored: ({ value }) => {
      const decoded = parseRecoverySweepState({ raw: value });
      if (decoded.isErr()) {
        return err(decoded.error);
      }
      if (decoded.value === undefined) {
        return err(RecoverySweepStateErrors.notAnObject());
      }
      return ok(decoded.value);
    },
    errors: {
      revisionConflict: RecoverySweepStateErrors.revisionConflict,
      storeUnavailable: RecoverySweepStateErrors.storeUnavailable,
    },
    readImport: readRetiredRecoverySweep,
  };
}

/**
 * The production port: the store the home selects, the retired file imported once.
 *
 * @returns the port the scheduled recovery verbs are handed
 */
export function recoverySweepPort(): RecoverySweepPort {
  return recoverySweepPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...recoverySweepDomainSeams(), id: "slack-recovery-sweep" }),
    }),
  });
}
