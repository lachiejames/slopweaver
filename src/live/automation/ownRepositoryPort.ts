/**
 * The own-repository history's port over the store's `recipe-own-repositories` row of `singleton_register`
 * (`src/store/singletonRegister.ts`). The retired file is imported once (`./ownRepositoryHomeImport.ts`).
 */
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { readRetiredOwnRepositories } from "./ownRepositoryHomeImport.js";
import {
  decodeOwnRepositoryDocument,
  OWN_REPOSITORIES_STORE_SOURCE,
  type OwnRepositoryDocument,
  type OwnRepositoryPort,
  type OwnRepositoryStoreError,
  OwnRepositoryStoreErrors,
} from "./ownRepositoryStore.js";
import { recipeDocumentPortOver } from "./recipeDocumentPort.js";

export type { OwnRepositoryPort } from "./ownRepositoryStore.js";

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function ownRepositoryDomainSeams(): Omit<
  SingletonRegisterSeams<OwnRepositoryDocument, OwnRepositoryStoreError>,
  "connect"
> {
  return {
    decodeStored: ({ value }) => decodeOwnRepositoryDocument({ source: OWN_REPOSITORIES_STORE_SOURCE, value }),
    errors: {
      revisionConflict: OwnRepositoryStoreErrors.revisionConflict,
      storeUnavailable: OwnRepositoryStoreErrors.storeUnavailable,
    },
    readImport: readRetiredOwnRepositories,
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the history's port
 */
export function ownRepositoryPort(): OwnRepositoryPort {
  return recipeDocumentPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...ownRepositoryDomainSeams(), id: "recipe-own-repositories" }),
    }),
  });
}
