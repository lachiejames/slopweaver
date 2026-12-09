/**
 * The corpus propagation port over two in-memory registers, for unit tests: the REAL port, the REAL register
 * orchestration and the REAL one-time import of the retired `live/recipe/propagation/` directory, the database alone
 * swapped (`../keyedRegisterFake.ts`).
 *
 * The one thing the fake does NOT model is the store's partial unique index admitting one open batch: a second open
 * under a NEW id succeeds here. That index is Postgres's to enforce and the integration lane's to prove
 * (`src/__tests__/integration/keyedRegisterStore.test.ts`); a unit test of `BATCH_ALREADY_OPEN` drives the same
 * refusal through an id that is already taken.
 */
import type { PropagationRecord, StoredPropagationBatch } from "../../live/resync/propagationBatch.js";
import type { PropagationError } from "../../live/resync/propagationErrors.js";
import {
  type PropagationPort,
  propagationBatchDomainSeams,
  propagationPortOver,
  propagationRecordDomainSeams,
} from "../../live/resync/propagationStore.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "../keyedRegisterFake.js";

/** The fixed instant a fake row is stamped with when the test names none. */
const FAKE_NOW = new Date("2026-09-08T12:00:00.000Z");

/** The two in-memory registers, so a test can count writes or fail the next call on either. */
export interface MemoryPropagationRegisters {
  readonly records: InMemoryKeyedRegister<PropagationRecord, PropagationError>;
  readonly batches: InMemoryKeyedRegister<StoredPropagationBatch, PropagationError>;
}

/**
 * Two fresh in-memory registers.
 *
 * @param now the clock every written row is stamped with
 * @returns the records and batches registers
 */
export function memoryPropagationRegisters({
  now = () => FAKE_NOW,
}: {
  now?: () => Date;
} = {}): MemoryPropagationRegisters {
  return {
    batches: inMemoryKeyedRegister({ ...propagationBatchDomainSeams(), now, seed: [] }),
    records: inMemoryKeyedRegister({ ...propagationRecordDomainSeams(), now, seed: [] }),
  };
}

/**
 * The propagation port over in-memory registers.
 *
 * @param registers the registers to run over, when a test keeps a handle on them; fresh ones otherwise
 * @returns the port
 */
export function memoryPropagationPort({
  registers = memoryPropagationRegisters(),
}: {
  registers?: MemoryPropagationRegisters;
} = {}): PropagationPort {
  return propagationPortOver({ registers });
}
