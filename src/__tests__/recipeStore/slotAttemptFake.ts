/**
 * The slot ledger over an in-memory store, for unit tests: the REAL port and register orchestration with the real
 * retired-file import and decoder, the database alone swapped (`../keyedRegisterFake.ts`).
 */

import type { RecipeSlotAttempt } from "../../live/automation/slotAttempt.js";
import type { RecipeSlotAttemptError } from "../../live/automation/slotAttemptErrors.js";
import {
  type RecipeSlotAttemptPort,
  recipeSlotAttemptPortOver,
  slotAttemptDomainSeams,
} from "../../live/automation/slotAttemptPort.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "../keyedRegisterFake.js";

/** The instant every fake row is stamped with. */
const FAKE_NOW = new Date("2026-09-08T00:00:00.000Z");

/**
 * The register under the port, so a test can count writes, make the next operation fail, or seed a row.
 *
 * @param seed rows present before any operation, each at revision 1 (the import marker is NOT claimed)
 * @returns the in-memory register
 */
export function memorySlotAttemptRegister({
  seed = [],
}: {
  seed?: readonly { readonly key: string; readonly document: unknown }[];
} = {}): InMemoryKeyedRegister<RecipeSlotAttempt, RecipeSlotAttemptError> {
  return inMemoryKeyedRegister({ ...slotAttemptDomainSeams(), now: () => FAKE_NOW, seed });
}

/**
 * The port over an in-memory store.
 *
 * @param register the register to run over, when a test keeps hold of it; a fresh empty one otherwise
 * @returns the port
 */
export function memoryRecipeSlotAttemptPort({
  register = memorySlotAttemptRegister(),
}: {
  register?: InMemoryKeyedRegister<RecipeSlotAttempt, RecipeSlotAttemptError>;
} = {}): RecipeSlotAttemptPort {
  return recipeSlotAttemptPortOver({ register });
}
