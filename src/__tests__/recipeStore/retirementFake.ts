/**
 * The automation retirement registry over an in-memory store, for unit tests: the REAL port and register orchestration
 * with the real retired-file import and decoder, the database alone swapped (`../singletonRegisterFixture.ts`).
 */
import { recipeDocumentPortOver } from "../../live/automation/recipeDocumentPort.js";
import { type RetirementPort, retirementDomainSeams } from "../../live/automation/retirementPort.js";
import { singletonRegister } from "../../store/singletonRegister.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "../singletonRegisterFixture.js";

/**
 * The port over an in-memory store.
 *
 * @param store the in-memory store, so a test can seed a row or count its connections; omitted, a fresh empty one
 * @returns the port
 */
export function memoryRetirementPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): RetirementPort {
  return recipeDocumentPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...retirementDomainSeams(), store }) }),
  });
}

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `RETIREMENTS_STORE_UNAVAILABLE`
 */
export function unavailableRetirementPort(): RetirementPort {
  return recipeDocumentPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(retirementDomainSeams()) }),
  });
}
