/**
 * The automation retirement registry's port over the store's `recipe-retirements` row of `singleton_register`
 * (`src/store/singletonRegister.ts`). The retired file is imported once (`./retirementHomeImport.ts`).
 */
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { recipeDocumentPortOver } from "./recipeDocumentPort.js";
import { readRetiredAutomationRetirements } from "./retirementHomeImport.js";
import {
  type AutomationRetirementDocument,
  type AutomationRetirementStoreError,
  AutomationRetirementStoreErrors,
  decodeAutomationRetirementDocument,
  RETIREMENTS_STORE_SOURCE,
  type RetirementPort,
} from "./retirementStore.js";

export type { RetirementPort } from "./retirementStore.js";

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function retirementDomainSeams(): Omit<
  SingletonRegisterSeams<AutomationRetirementDocument, AutomationRetirementStoreError>,
  "connect"
> {
  return {
    decodeStored: ({ value }) => decodeAutomationRetirementDocument({ source: RETIREMENTS_STORE_SOURCE, value }),
    errors: {
      revisionConflict: AutomationRetirementStoreErrors.revisionConflict,
      storeUnavailable: AutomationRetirementStoreErrors.storeUnavailable,
    },
    readImport: readRetiredAutomationRetirements,
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the registry's port
 */
export function retirementPort(): RetirementPort {
  return recipeDocumentPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...retirementDomainSeams(), id: "recipe-retirements" }),
    }),
  });
}
