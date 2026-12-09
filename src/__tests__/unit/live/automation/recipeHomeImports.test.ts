/**
 * The recipe registers' one-time import seams (`*HomeImport.ts`) read directly, over a throwaway home: what each
 * answers for a home that never held the retired file, and for one that did. Every port's own test drives these
 * through the in-memory register; this file pins the seam itself, so a reading that drifts shows here first.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { readDefinitionHomeImport } from "../../../../live/automation/definitionHomeImport.js";
import { readRetiredDefinitionRuns } from "../../../../live/automation/definitionRunHomeImport.js";
import { failureExplanationImportFiles } from "../../../../live/automation/failureExplanationHomeImport.js";
import { readRetiredFindingDebts } from "../../../../live/automation/findingDebtHomeImport.js";
import { readRetiredOwnRepositories } from "../../../../live/automation/ownRepositoryHomeImport.js";
import { retiredFileBytes, singleStreamImportFile } from "../../../../live/automation/recipeHomeImport.js";
import { recipeLedgerErrors } from "../../../../live/automation/recipeLedgerPort.js";
import { repairTakeImportFiles } from "../../../../live/automation/repairTakeHomeImport.js";
import { readRetiredAutomationRetirements } from "../../../../live/automation/retirementHomeImport.js";
import { rowSwitchImportFiles } from "../../../../live/automation/rowSwitchHomeImport.js";
import {
  readMetricsPushImport,
  readPostingImport,
  readSlotAttemptImport,
} from "../../../../live/automation/slotAttemptHomeImport.js";
import { readRetiredTeamRepositories } from "../../../../live/automation/teamRepositoryHomeImport.js";
import { ResyncStoreErrors } from "../../../../live/resync/resyncStoreErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "recipe-imports-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write one retired file under the home, creating its directory. */
function retired({ path, text }: { path: string; text: string }): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
}

describe("the keyed registers' import seams on a home that never held the retired directory", () => {
  it("answers absent for every keyed register, importing nothing", () => {
    expect(unwrap(readDefinitionHomeImport({ home }))).toEqual({ state: "absent" });
    expect(unwrap(readRetiredFindingDebts({ home }))).toEqual({ state: "absent" });
    expect(unwrap(readSlotAttemptImport({ home }))).toEqual({ state: "absent" });
    expect(unwrap(readPostingImport({ home }))).toEqual({ state: "absent" });
    expect(unwrap(readMetricsPushImport({ home }))).toEqual({ state: "absent" });
  });
});

describe("the singleton registers' import seams", () => {
  it("answers no document for a home that never held the retired file", () => {
    expect(unwrap(readRetiredDefinitionRuns({ home }))).toBe(undefined);
    expect(unwrap(readRetiredOwnRepositories({ home }))).toBe(undefined);
    expect(unwrap(readRetiredAutomationRetirements({ home }))).toBe(undefined);
    expect(unwrap(readRetiredTeamRepositories({ home }))).toBe(undefined);
  });

  it("refuses a retired file that is not JSON rather than importing nothing", () => {
    const paths = stateHomePaths({ home }).live.recipe;
    retired({ path: paths.ownRepositoriesJson, text: "{ torn" });
    retired({ path: paths.teamRepositoriesJson, text: "{ torn" });

    expect(readRetiredOwnRepositories({ home }).isErr()).toBe(true);
    expect(unwrapErr(readRetiredTeamRepositories({ home })).message).toContain(paths.teamRepositoriesJson);
  });
});

describe("the ledgers' import seams", () => {
  it("list the one retired journal each ledger imports, whether or not it is there", () => {
    const paths = stateHomePaths({ home }).live.recipe;
    expect(unwrap(repairTakeImportFiles({ home }))).toEqual([
      { path: paths.repairsJsonl, relativePath: "live/recipe/repairs.jsonl", stream: "" },
    ]);
    expect(unwrap(failureExplanationImportFiles({ home }))).toEqual([
      {
        path: paths.failureExplanationsJsonl,
        relativePath: "live/recipe/failure-explanations.jsonl",
        stream: "",
      },
    ]);
    expect(unwrap(rowSwitchImportFiles({ home }))).toEqual([
      { path: paths.switchesJsonl, relativePath: "live/recipe/switches.jsonl", stream: "" },
    ]);
  });

  it("names a single-stream file relative to the home", () => {
    expect(singleStreamImportFile({ home, path: join(home, "live", "recipe", "x.jsonl") })).toEqual({
      path: join(home, "live", "recipe", "x.jsonl"),
      relativePath: "live/recipe/x.jsonl",
      stream: "",
    });
  });

  it("builds a ledger's duplicate-append refusal in its own register's code", () => {
    expect(recipeLedgerErrors({ register: "repairs" }).alreadyAppended({ seq: 4, uniqueKey: "k" })).toEqual({
      code: "REPAIRS_ALREADY_APPENDED",
      key: "k",
      message: "the recipe repairs register already holds k (line 4); nothing was appended",
      register: "repairs",
    });
  });
});

describe("retiredFileBytes", () => {
  it("answers null for a file that is not there, and the bytes of one that is", () => {
    const path = join(home, "live", "recipe", "one.json");
    expect(unwrap(retiredFileBytes({ path }))).toBe(null);
    retired({ path, text: "{}" });
    expect(unwrap(retiredFileBytes({ path }))!.toString("utf8")).toBe("{}");
  });

  it("refuses a path that is not a regular file", () => {
    const path = join(home, "live", "recipe", "a-directory");
    mkdirSync(path, { recursive: true });
    expect(String(unwrapErr(retiredFileBytes({ path })).cause)).toBe("Error: not a regular file");
  });
});

describe("ResyncStoreErrors", () => {
  it("names the register a resync-store failure is about, in its own code", () => {
    expect(
      ResyncStoreErrors.storeUnavailable({ doing: "be opened", reason: "down", register: "resync-state" }).code,
    ).toBe("RESYNC_STATE_STORE_UNAVAILABLE");
    expect(
      ResyncStoreErrors.storeRevisionConflict({ expectedRevision: 2, key: "resync-owned", register: "resync-owned" })
        .message,
    ).toBe(
      "the resync-owned record resync-owned moved under this write (expected revision 2); nothing was written and " +
        "nothing is retried — another process recorded first, run the verb again",
    );
  });
});
