/**
 * Every recipe register's port, as ONE bundle a verb builds once and hands down — `RecipeStorePorts`.
 *
 * The recipe records used to be files under `$SLOPWEAVER_HOME/live/recipe/`; each now lives in the store (a row of
 * `singleton_register`, `keyed_register` or `ledger_line`) behind its own domain port, and each port imports its
 * retired file ONCE (`*HomeImport.ts`) and never reads it again. A composition root — a verb's production deps, a
 * monitor source, the Automations reader — calls {@link recipeStorePorts} and passes on the slice each callee needs;
 * a unit test builds the same bundle over the in-memory register fakes (`src/__tests__/recipeStorePortsFake.ts`).
 * Nothing defaults a port: the bundle is a REQUIRED field wherever it travels.
 */

import { type PropagationPort, propagationPort } from "../resync/propagationStore.js";
import { type ResyncOwnedPort, resyncOwnedPort } from "../resync/resyncOwnedPort.js";
import { type ResyncStatePort, resyncStatePort } from "../resync/resyncStatePort.js";
import { type RecipeDefinitionPort, recipeDefinitionPort } from "./definitionPort.js";
import { type DefinitionRunPort, definitionRunPort } from "./definitionRunPort.js";
import { type FailureExplanationPort, failureExplanationPort } from "./failureExplanationPort.js";
import { type FindingDebtPort, findingDebtPort } from "./findingDebtPort.js";
import { type MetricsPushRecordPort, metricsPushRecordPort } from "./metricsPushPort.js";
import { type OwnRepositoryPort, ownRepositoryPort } from "./ownRepositoryPort.js";
import { type FiringPostingPort, firingPostingPort } from "./postingPort.js";
import { type RepairTakePort, repairTakePort } from "./repairTakePort.js";
import { type RetirementPort, retirementPort } from "./retirementPort.js";
import { type RowSwitchPort, rowSwitchPort } from "./rowSwitchPort.js";
import { type RecipeSlotAttemptPort, recipeSlotAttemptPort } from "./slotAttemptPort.js";
import { type TeamRepositoryPort, teamRepositoryPort } from "./teamRepositoryPort.js";

/** Every recipe register's port. */
export interface RecipeStorePorts {
  readonly definitions: RecipeDefinitionPort;
  readonly definitionRuns: DefinitionRunPort;
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly postings: FiringPostingPort;
  readonly metricsPush: MetricsPushRecordPort;
  readonly repairs: RepairTakePort;
  readonly failureExplanations: FailureExplanationPort;
  readonly findingDebts: FindingDebtPort;
  readonly resyncOwned: ResyncOwnedPort;
  readonly teamRepositories: TeamRepositoryPort;
  readonly ownRepositories: OwnRepositoryPort;
  readonly retirements: RetirementPort;
  readonly switches: RowSwitchPort;
  readonly resyncState: ResyncStatePort;
  readonly propagation: PropagationPort;
}

/**
 * The production bundle: every port over the store the home selects. Building it opens nothing — each operation
 * opens its own connection.
 *
 * @returns every recipe register's production port
 */
export function recipeStorePorts(): RecipeStorePorts {
  return {
    definitionRuns: definitionRunPort(),
    definitions: recipeDefinitionPort(),
    failureExplanations: failureExplanationPort(),
    findingDebts: findingDebtPort(),
    metricsPush: metricsPushRecordPort(),
    ownRepositories: ownRepositoryPort(),
    postings: firingPostingPort(),
    propagation: propagationPort(),
    repairs: repairTakePort(),
    resyncOwned: resyncOwnedPort(),
    resyncState: resyncStatePort(),
    retirements: retirementPort(),
    slotAttempts: recipeSlotAttemptPort(),
    switches: rowSwitchPort(),
    teamRepositories: teamRepositoryPort(),
  };
}
