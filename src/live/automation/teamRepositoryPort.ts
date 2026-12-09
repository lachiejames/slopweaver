/**
 * The team repository registry's port over the store's `recipe-team-repositories` row of `singleton_register`
 * (`src/store/singletonRegister.ts`): the one door `register-standing`, `automation due` and the declared rows read
 * the registry through. The retired file is imported once (`./teamRepositoryHomeImport.ts`).
 */
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { recipeDocumentPortOver } from "./recipeDocumentPort.js";
import { readRetiredTeamRepositories } from "./teamRepositoryHomeImport.js";
import {
  decodeTeamRepositoryDocument,
  TEAM_REPOSITORIES_STORE_SOURCE,
  type TeamRepositoryDocument,
  type TeamRepositoryPort,
  type TeamRepositoryStoreError,
  TeamRepositoryStoreErrors,
} from "./teamRepositoryStore.js";

export type { TeamRepositoryPort } from "./teamRepositoryStore.js";

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function teamRepositoryDomainSeams(): Omit<
  SingletonRegisterSeams<TeamRepositoryDocument, TeamRepositoryStoreError>,
  "connect"
> {
  return {
    decodeStored: ({ value }) => decodeTeamRepositoryDocument({ source: TEAM_REPOSITORIES_STORE_SOURCE, value }),
    errors: {
      revisionConflict: TeamRepositoryStoreErrors.revisionConflict,
      storeUnavailable: TeamRepositoryStoreErrors.storeUnavailable,
    },
    readImport: readRetiredTeamRepositories,
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the registry's port
 */
export function teamRepositoryPort(): TeamRepositoryPort {
  return recipeDocumentPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...teamRepositoryDomainSeams(), id: "recipe-team-repositories" }),
    }),
  });
}
