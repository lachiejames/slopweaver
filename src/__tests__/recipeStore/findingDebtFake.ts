/**
 * The owed-findings register over an in-memory keyed register, for unit tests: the REAL port and register
 * orchestration with the real retired-directory import, the database alone swapped (`../keyedRegisterFake.ts`).
 */
import type { RecipeError } from "../../live/automation/errors.js";
import {
  type FindingDebtPort,
  findingDebtDomainSeams,
  findingDebtPortOver,
} from "../../live/automation/findingDebtPort.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "../keyedRegisterFake.js";

/** A fixed clock, so a stamped row reads the same on every run. */
const FIXED_NOW = (): Date => new Date("2026-09-08T12:00:00.000Z");

/**
 * The in-memory register the port runs over, for a test that asserts on its store or makes it refuse.
 *
 * @returns the register
 */
export function memoryFindingDebtRegister(): InMemoryKeyedRegister<unknown, RecipeError> {
  return inMemoryKeyedRegister({ ...findingDebtDomainSeams(), now: FIXED_NOW, seed: [] });
}

/**
 * The port over an in-memory register.
 *
 * @param register the register to run over, when a test keeps a handle on it; a fresh one otherwise
 * @returns the port
 */
export function memoryFindingDebtPort({
  register = memoryFindingDebtRegister(),
}: {
  register?: InMemoryKeyedRegister<unknown, RecipeError>;
} = {}): FindingDebtPort {
  return findingDebtPortOver({ register });
}
