/**
 * The recipe definitions port over an in-memory register, for unit tests: the REAL port, the REAL register
 * orchestration and the REAL one-time import of the retired `live/recipe/definitions/` directory, the database alone
 * swapped (`../keyedRegisterFake.ts`). A test that seeds definition files under its throwaway home sees them imported
 * once, exactly as an install with an empty store does.
 */

import {
  type RecipeDefinitionPort,
  recipeDefinitionDomainSeams,
  recipeDefinitionPortOver,
} from "../../live/automation/definitionPort.js";
import type { RecipeError } from "../../live/automation/errors.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister } from "../keyedRegisterFake.js";

/** The fixed instant a fake row is stamped with when the test names none. */
const FAKE_NOW = new Date("2026-09-08T12:00:00.000Z");

/**
 * The in-memory register the definitions port runs over, so a test can seed, count writes or fail the next call.
 *
 * @param now the clock every written row is stamped with
 * @returns the register
 */
export function memoryRecipeDefinitionRegister({
  now = () => FAKE_NOW,
}: {
  now?: () => Date;
} = {}): InMemoryKeyedRegister<unknown, RecipeError> {
  return inMemoryKeyedRegister({ ...recipeDefinitionDomainSeams(), now, seed: [] });
}

/**
 * The definitions port over a fresh in-memory register.
 *
 * @param register the register to run over, when a test keeps a handle on it; a fresh one otherwise
 * @returns the port
 */
export function memoryRecipeDefinitionPort({
  register = memoryRecipeDefinitionRegister(),
}: {
  register?: InMemoryKeyedRegister<unknown, RecipeError>;
} = {}): RecipeDefinitionPort {
  return recipeDefinitionPortOver({ register });
}
