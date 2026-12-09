/**
 * Writing a recipe store into an explicit temp home: definition files and a run-stamps file, in the shapes
 * the real readers parse. Shared by the silent-row reader's own test and the `recipe-stopped` monitor's pass
 * test, so the two cannot drift on what a stored row looks like.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { RECIPE_DEFINITION_SCHEMA_VERSION, type RecipeDefinition } from "../../../../live/automation/definition.js";
import { RECIPE_DEFINITION_RUNS_SCHEMA_VERSION } from "../../../../live/automation/definitionRunStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import type { MemorySingletonStore } from "../../../singletonRegisterFixture.js";

/**
 * A daily verb-run row, overridable field by field.
 *
 * @param over the fields a case changes
 * @returns the definition
 */
export function dailyRow(over: Partial<RecipeDefinition> = {}): RecipeDefinition {
  return {
    cadence: "30 9 * * *",
    destination: { kind: "local-atlas" },
    effect: "read",
    enabled: true,
    kind: "verb-run",
    onMissed: "backfill",
    params: { argv: ["atlas", "freshness"] },
    recipeId: "vulnfix-digest-acme-admin",
    schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
    ...over,
  };
}

/**
 * Write each definition as its own file in the home's definitions directory.
 *
 * @param home the explicit temp home
 * @param rows the definitions to write, one file each
 * @returns the definitions directory
 */
export function writeRecipeDefinitions({ home, rows }: { home: string; rows: readonly RecipeDefinition[] }): string {
  const directory = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(directory, { recursive: true });
  for (const definition of rows) {
    writeFileSync(join(directory, `${definition.recipeId}.json`), JSON.stringify(definition), "utf8");
  }
  return directory;
}

/**
 * Write the RETIRED run-stamps file with one successful run per named row, each at its own instant — which is
 * also the slot it covered. The runs register (`live/automation/definitionRunPort.ts`) imports it once, on its
 * first read through an in-memory store with no row yet, exactly as an install upgrading from the file does; a
 * write after that first read is ignored, so seed before the reader runs.
 *
 * @param home the explicit temp home
 * @param stamps recipe id → the instant it last ran; a row left out has never run
 * @returns the retired run-stamps file
 */
export function stampRecipeRuns({ home, stamps }: { home: string; stamps: Readonly<Record<string, string>> }): string {
  const path = stateHomePaths({ home }).live.recipe.definitionRunsJson;
  mkdirSync(dirname(path), { recursive: true });
  const runs = Object.fromEntries(
    Object.entries(stamps).map(([recipeId, atIso]) => [
      recipeId,
      { exitCode: 0, lastRunAtIso: atIso, watermarkIso: atIso },
    ]),
  );
  writeFileSync(path, JSON.stringify({ runs, schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION }), "utf8");
  return path;
}

/**
 * Write the RETIRED repairs file with one taken repair per entry, one JSON line each. The repairs register imports it
 * once, on its first read through a store with no row yet, so seed before the reader runs.
 *
 * @param home the explicit temp home
 * @param takes each stopped row a seat took the repair of, the board row it took it on, and when
 * @returns the retired repairs file
 */
export function seedRepairs({
  home,
  takes,
}: {
  home: string;
  takes: readonly { readonly recipeId: string; readonly row: string; readonly takenIso: string }[];
}): string {
  const path = stateHomePaths({ home }).live.recipe.repairsJsonl;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, takes.map((take) => `${JSON.stringify(take)}\n`).join(""), "utf8");
  return path;
}

/**
 * Put the runs register's stored row for `home` straight into an in-memory store, REPLACING whatever it held — one
 * successful run per named row, each at its own instant. Unlike {@link stampRecipeRuns} it can be called again
 * mid-test, and unlike a recorded run it can move a stamp backwards: a case that needs a row to go stale again sets
 * the register to exactly that, as the store would hold it.
 *
 * @param store the in-memory store the test's runs port runs over (`memoryDefinitionRunPort({ store })`)
 * @param home the home whose row is replaced
 * @param stamps recipe id → the instant it last ran; a row left out has never run
 */
export function stampRecipeRunsInStore({
  store,
  home,
  stamps,
}: {
  store: MemorySingletonStore;
  home: string;
  stamps: Readonly<Record<string, string>>;
}): void {
  const runs = Object.fromEntries(
    Object.entries(stamps).map(([recipeId, atIso]) => [
      recipeId,
      { exitCode: 0, lastRunAtIso: atIso, watermarkIso: atIso },
    ]),
  );
  const current = store.rows.get(home);
  const revision = current === undefined ? 1 : current.revision + 1;
  store.rows.set(home, { document: { runs, schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION }, revision });
}
