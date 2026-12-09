/**
 * The definition-runs register over an in-memory store, for unit tests: the REAL port, lock and register
 * orchestration with the real retired-file import and decoder, the database alone swapped
 * (`../singletonRegisterFixture.ts`).
 */
import {
  type DefinitionRunPort,
  definitionRunDomainSeams,
  definitionRunPortOver,
} from "../../live/automation/definitionRunPort.js";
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
export function memoryDefinitionRunPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): DefinitionRunPort {
  return definitionRunPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...definitionRunDomainSeams(), store }) }),
  });
}

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `RUNS_STORE_UNAVAILABLE` (a record after its lock is taken)
 */
export function unavailableDefinitionRunPort(): DefinitionRunPort {
  return definitionRunPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(definitionRunDomainSeams()) }),
  });
}
