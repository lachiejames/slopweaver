/**
 * The resync-state port over an in-memory register, for unit tests: the REAL port, the REAL register orchestration and
 * the REAL one-time import of the retired `live/recipe/resync-state/` directory, the database alone swapped
 * (`../keyedRegisterFake.ts`). A test that seeds record files under its throwaway home sees them imported once.
 */
import type { ResyncError, ResyncState } from "../../live/resync/outcome.js";
import {
  type ResyncStatePort,
  resyncStateDomainSeams,
  resyncStatePortOver,
} from "../../live/resync/resyncStatePort.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "../keyedRegisterFake.js";

/** The fixed instant a fake row is stamped with when the test names none. */
const FAKE_NOW = new Date("2026-09-08T12:00:00.000Z");

/**
 * The in-memory register the resync-state port runs over, so a test can count writes or fail the next call.
 *
 * @param now the clock every written row is stamped with
 * @returns the register
 */
export function memoryResyncStateRegister({
  now = () => FAKE_NOW,
}: {
  now?: () => Date;
} = {}): InMemoryKeyedRegister<ResyncState, ResyncError> {
  return inMemoryKeyedRegister({ ...resyncStateDomainSeams(), now, seed: [] });
}

/**
 * The resync-state port over an in-memory register.
 *
 * @param register the register to run over, when a test keeps a handle on it; a fresh one otherwise
 * @returns the port
 */
export function memoryResyncStatePort({
  register = memoryResyncStateRegister(),
}: {
  register?: InMemoryKeyedRegister<ResyncState, ResyncError>;
} = {}): ResyncStatePort {
  return resyncStatePortOver({ register });
}
