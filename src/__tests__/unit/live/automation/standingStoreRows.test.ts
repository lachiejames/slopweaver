/**
 * The store's standing rows: the whole-fleet nightly import, the memory-only one declared off beside it, and the
 * restore rehearsal — each read off the shipped list, never rebuilt here.
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_BACKUP_CADENCE } from "../../../../cli/commands/store/backupCore.js";
import { parseImportFleetArgs } from "../../../../cli/commands/store/importFleetArgs.js";
import { unwrap } from "../../../../lib/result.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION } from "../../../../live/automation/definition.js";
import { GENERIC_STANDING_ROWS } from "../../../../live/automation/standingRows.js";
import {
  REHEARSAL_RECIPE_ID,
  STORE_IMPORT_FLEET_NIGHTLY,
  STORE_IMPORT_MEMORY_NIGHTLY,
  STORE_RESTORE_REHEARSAL,
} from "../../../../live/automation/standingStoreRows.js";
import { planVerbRun, VERB_RUN_KIND } from "../../../../live/automation/verbRun.js";

describe("the store's standing rows", () => {
  it("requires the nightly fleet import, every leg, half an hour before the backup dumps the store", () => {
    const nightly = GENERIC_STANDING_ROWS.find(
      (declared) => declared.definition.recipeId === "store-import-fleet-nightly",
    )!;
    expect(nightly).toBe(STORE_IMPORT_FLEET_NIGHTLY);
    expect(GENERIC_STANDING_ROWS).toContain(STORE_RESTORE_REHEARSAL);
    expect(STORE_RESTORE_REHEARSAL.definition.recipeId).toBe(REHEARSAL_RECIPE_ID);
    expect(nightly.definition).toEqual({
      cadence: "30 2 * * *",
      destination: { kind: "local-atlas" },
      effect: "read-write",
      enabled: true,
      kind: VERB_RUN_KIND,
      onMissed: "backfill",
      params: { argv: ["store", "import-fleet"] },
      recipeId: "store-import-fleet-nightly",
      schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
    });
    expect(DEFAULT_BACKUP_CADENCE).toBe("0 3 * * *");
    expect(unwrap(planVerbRun({ definition: nightly.definition })).verb).toBe("import-fleet");
  });

  it("declares the nightly memory import OFF, the memory leg alone, half an hour before the whole-fleet row", () => {
    const memory = GENERIC_STANDING_ROWS.find(
      (declared) => declared.definition.recipeId === "store-import-memory-nightly",
    )!;
    expect(memory).toBe(STORE_IMPORT_MEMORY_NIGHTLY);
    expect(memory.definition).toEqual({
      cadence: "0 2 * * *",
      destination: { kind: "local-atlas" },
      effect: "read-write",
      enabled: false,
      kind: VERB_RUN_KIND,
      onMissed: "backfill",
      params: { argv: ["store", "import-fleet", "--only", "memory"] },
      recipeId: "store-import-memory-nightly",
      schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
    });
    expect(unwrap(parseImportFleetArgs({ argv: ["--only", "memory"] })).legs).toEqual(["memory"]);
    expect(unwrap(planVerbRun({ definition: memory.definition })).verb).toBe("import-fleet");
  });
});
