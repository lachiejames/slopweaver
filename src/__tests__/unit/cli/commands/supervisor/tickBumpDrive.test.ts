/**
 * `supervisor tick open`'s bump-drive selection over a temp home and an in-memory recipe store: the store's own drive
 * rows, judged by their own cadence, decide which landing repositories the tick drives itself (a row absent from the
 * store once left nine bumps unpressed for a day). The rows and runs are seeded as the retired `live/recipe/` files,
 * which the in-memory registers import once, exactly as an install with an empty store does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { tickBumpDriveSelection } from "../../../../../cli/commands/supervisor/tickBumpDrive.js";
import type { RecipeStorePorts } from "../../../../../live/automation/ports.js";
import { teamStandingRows } from "../../../../../live/automation/teamStandingRows.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { memoryRecipeStorePorts } from "../../../../recipeStorePortsFake.js";

const NOW = "2026-10-30T01:30:00.000Z";

let home: string;
let recipe: RecipeStorePorts;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "tick-bump-drive-"));
  recipe = memoryRecipeStorePorts();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The selection for `acme/widgets` (or `landingRepos`) over this test's home and store. */
function select({ landingRepos = ["acme/widgets"] }: { landingRepos?: readonly string[] } = {}): ReturnType<
  typeof tickBumpDriveSelection
> {
  return tickBumpDriveSelection({ home, landingRepos, nowIso: NOW, recipe });
}

/** Store one drive row for `acme/widgets`, shaped exactly as the build declares one. */
function storeDriveRow({
  enabled = true,
  argv = ["github", "bump-drive", "--repo", "acme/widgets"],
  cadence,
}: { enabled?: boolean; argv?: readonly string[]; cadence?: string } = {}): void {
  const declared = teamStandingRows({ repository: "acme/widgets" }).find((row) =>
    row.definition.recipeId.startsWith("bump-drive-"),
  )!;
  const dir = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(dir, { recursive: true });
  const definition = {
    ...declared.definition,
    ...(cadence === undefined ? {} : { cadence }),
    enabled,
    params: { argv },
    recipeId: "bump-drive-widgets",
  };
  writeFileSync(join(dir, "bump-drive-widgets.json"), JSON.stringify(definition));
}

/** Stamp the drive row's last run with the given watermark, in the retired runs file. */
function storeRun({ watermarkIso }: { watermarkIso: string }): void {
  const run = { exitCode: 0, lastRunAtIso: watermarkIso, watermarkIso };
  writeFileSync(
    stateHomePaths({ home }).live.recipe.definitionRunsJson,
    JSON.stringify({ runs: { "bump-drive-widgets": run }, schemaVersion: 1 }),
  );
}

describe("tickBumpDriveSelection", () => {
  it("drives a landing repository the store holds no drive row for — the measured defect", async () => {
    const selection = await select();

    expect(selection.repos).toEqual(["acme/widgets"]);
    expect(selection.lines).toEqual([
      "bump-drive acme/widgets: driven by this tick — no bump-drive row is stored for it",
    ]);
  });

  it("drives a repository whose row ran at this instant and so is between firings", async () => {
    storeDriveRow();
    storeRun({ watermarkIso: NOW });

    expect((await select()).repos).toEqual(["acme/widgets"]);
  });

  it("leaves a row that has never run — so is DUE — to the automation pass", async () => {
    storeDriveRow();

    const selection = await select();

    expect(selection.repos).toEqual([]);
    expect(selection.lines).toEqual([
      "bump-drive acme/widgets: not driven by this tick — bump-drive-widgets is due, so the automation pass fires it",
    ]);
  });

  it("respects a disabled row", async () => {
    storeDriveRow({ enabled: false });
    storeRun({ watermarkIso: NOW });

    expect((await select()).lines).toEqual([
      "bump-drive acme/widgets: not driven by this tick — bump-drive-widgets is disabled",
    ]);
  });

  it("drives a repository whose stored row has a cadence the calculus refuses, which never fires", async () => {
    storeDriveRow({ cadence: "not-a-cron" });

    const selection = await select();

    expect(selection.repos).toEqual(["acme/widgets"]);
    expect(selection.lines[0]!).toContain("bump-drive-widgets's cadence was refused (");
  });

  it("is not stopped by a stored row with `--dry-run`, which is a worklist rather than a drive", async () => {
    storeDriveRow({ argv: ["github", "bump-drive", "--repo", "acme/widgets", "--dry-run"] });

    expect((await select()).repos).toEqual(["acme/widgets"]);
  });

  it("judges every stored drive row due when the runs register will not read, and says why", async () => {
    storeDriveRow();
    writeFileSync(stateHomePaths({ home }).live.recipe.definitionRunsJson, "{ torn");

    const selection = await select();

    expect(selection.repos).toEqual([]);
    expect(selection.lines[0]!).toContain("every stored drive row is judged never run, so due");
  });

  it("drives nothing when a stored drive row cannot be read, since it may be a disabled row", async () => {
    // A retired file the definitions register imports as-is, and its reader then rejects.
    const dir = stateHomePaths({ home }).live.recipe.definitionsDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bump-drive-widgets.json"), JSON.stringify({ recipeId: "bump-drive-widgets" }));

    expect(await select()).toEqual({
      lines: [
        "bump-drive: driving no repository — bump-drive-widgets.json could not be read, so its repository and state are unknown",
      ],
      repos: [],
    });
  });

  it("reads nothing and drives nothing when the seat lands no repository", async () => {
    expect(await select({ landingRepos: [] })).toEqual({ lines: [], repos: [] });
  });
});
