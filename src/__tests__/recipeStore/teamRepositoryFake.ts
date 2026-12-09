/**
 * The team repository registry over an in-memory store, for unit tests: the REAL port and register orchestration with
 * the real retired-file import and decoder, the database alone swapped (`../singletonRegisterFixture.ts`).
 */
import { recipeDocumentPortOver } from "../../live/automation/recipeDocumentPort.js";
import { type TeamRepositoryPort, teamRepositoryDomainSeams } from "../../live/automation/teamRepositoryPort.js";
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
export function memoryTeamRepositoryPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): TeamRepositoryPort {
  return recipeDocumentPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...teamRepositoryDomainSeams(), store }) }),
  });
}

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `TEAM_REPOSITORIES_STORE_UNAVAILABLE`
 */
export function unavailableTeamRepositoryPort(): TeamRepositoryPort {
  return recipeDocumentPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(teamRepositoryDomainSeams()) }),
  });
}
