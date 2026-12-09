/**
 * Every recipe register's port over in-memory register fakes, as the ONE bundle a unit test hands a verb or a
 * reader in place of `recipeStorePorts()` (`src/live/automation/ports.ts`). Each port is the REAL port over the
 * REAL register orchestration, with the domain's real decoder and real one-time import (`*HomeImport.ts`), so a
 * test that seeds the retired `live/recipe/` files under its throwaway home sees them imported once, exactly as an
 * install with an empty store does. Plain fakes, not mocks (`.claude/rules/testing.md`).
 *
 * One bundle is one store: build a fresh one per test, and hand the SAME one to every verb a test runs in sequence,
 * so a claim and its settle see one ledger.
 */
import type { RecipeStorePorts } from "../live/automation/ports.js";
import { memoryDefinitionRunPort } from "./recipeStore/definitionRunFake.js";
import { memoryRecipeDefinitionPort } from "./recipeStore/definitionFake.js";
import { memoryFailureExplanationPort } from "./recipeStore/failureExplanationFake.js";
import { memoryFindingDebtPort } from "./recipeStore/findingDebtFake.js";
import { memoryMetricsPushRecordPort } from "./recipeStore/metricsPushFake.js";
import { memoryOwnRepositoryPort } from "./recipeStore/ownRepositoryFake.js";
import { memoryFiringPostingPort } from "./recipeStore/postingFake.js";
import { memoryPropagationPort } from "./recipeStore/propagationFake.js";
import { memoryRepairTakePort } from "./recipeStore/repairTakeFake.js";
import { memoryResyncOwnedPort } from "./recipeStore/resyncOwnedFake.js";
import { memoryResyncStatePort } from "./recipeStore/resyncStateFake.js";
import { memoryRetirementPort } from "./recipeStore/retirementFake.js";
import { memoryRowSwitchPort } from "./recipeStore/rowSwitchFake.js";
import { memoryRecipeSlotAttemptPort } from "./recipeStore/slotAttemptFake.js";
import { memoryTeamRepositoryPort } from "./recipeStore/teamRepositoryFake.js";

/**
 * A fresh bundle over empty in-memory stores.
 *
 * @param overrides ports a test supplies itself — one it wants to observe, or one over a store that is down
 * @returns every recipe register's port
 */
export function memoryRecipeStorePorts({
  overrides = {},
}: {
  overrides?: Partial<RecipeStorePorts>;
} = {}): RecipeStorePorts {
  return {
    definitionRuns: memoryDefinitionRunPort(),
    definitions: memoryRecipeDefinitionPort(),
    failureExplanations: memoryFailureExplanationPort(),
    findingDebts: memoryFindingDebtPort(),
    metricsPush: memoryMetricsPushRecordPort(),
    ownRepositories: memoryOwnRepositoryPort(),
    postings: memoryFiringPostingPort(),
    propagation: memoryPropagationPort(),
    repairs: memoryRepairTakePort(),
    resyncOwned: memoryResyncOwnedPort(),
    resyncState: memoryResyncStatePort(),
    retirements: memoryRetirementPort(),
    slotAttempts: memoryRecipeSlotAttemptPort(),
    switches: memoryRowSwitchPort(),
    teamRepositories: memoryTeamRepositoryPort(),
    ...overrides,
  };
}
