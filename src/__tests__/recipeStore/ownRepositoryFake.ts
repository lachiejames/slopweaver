/**
 * The own-repository history over an in-memory store, for unit tests: the REAL port and register orchestration with
 * the real retired-file import and decoder, the database alone swapped (`../singletonRegisterFixture.ts`).
 */
import { type OwnRepositoryPort, ownRepositoryDomainSeams } from "../../live/automation/ownRepositoryPort.js";
import { recipeDocumentPortOver } from "../../live/automation/recipeDocumentPort.js";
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
export function memoryOwnRepositoryPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): OwnRepositoryPort {
  return recipeDocumentPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...ownRepositoryDomainSeams(), store }) }),
  });
}

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `OWN_REPOSITORIES_STORE_UNAVAILABLE`
 */
export function unavailableOwnRepositoryPort(): OwnRepositoryPort {
  return recipeDocumentPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(ownRepositoryDomainSeams()) }),
  });
}
