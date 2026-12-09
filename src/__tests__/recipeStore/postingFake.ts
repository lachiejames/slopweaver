/**
 * The firing-posting register over an in-memory store, for unit tests: the REAL port and register orchestration with
 * the real retired-file import and decoder, the database alone swapped (`../keyedRegisterFake.ts`).
 */
import type { RecipeError } from "../../live/automation/errors.js";
import type { FiringPosting } from "../../live/automation/postingLedger.js";
import {
  type FiringPostingPort,
  firingPostingDomainSeams,
  firingPostingPortOver,
} from "../../live/automation/postingPort.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "../keyedRegisterFake.js";

/** The instant every fake row is stamped with. */
const FAKE_NOW = new Date("2026-09-08T00:00:00.000Z");

/**
 * The register under the port, so a test can count writes or make the next operation fail.
 *
 * @returns a fresh, empty in-memory register
 */
export function memoryPostingRegister(): InMemoryKeyedRegister<FiringPosting, RecipeError> {
  return inMemoryKeyedRegister({ ...firingPostingDomainSeams(), now: () => FAKE_NOW, seed: [] });
}

/**
 * The port over an in-memory store.
 *
 * @param register the register to run over, when a test keeps hold of it; a fresh empty one otherwise
 * @returns the port
 */
export function memoryFiringPostingPort({
  register = memoryPostingRegister(),
}: {
  register?: InMemoryKeyedRegister<FiringPosting, RecipeError>;
} = {}): FiringPostingPort {
  return firingPostingPortOver({ register });
}
