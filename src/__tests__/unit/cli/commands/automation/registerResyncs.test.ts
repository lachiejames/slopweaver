import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  parseRegisterResyncsArgs,
  type RegisterResyncsDeps,
  registerResyncsLines,
  runRegisterResyncs,
} from "../../../../../cli/commands/automation/registerResyncs.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { RecipeStorePorts } from "../../../../../live/automation/ports.js";
import { writeAutomationRetirements } from "../../../../../live/automation/retirementStore.js";
import { readResyncRoster } from "../../../../../live/resync/roster.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { NO_PROTECTION } from "../../../../noProtection.js";
import { memoryRecipeStorePorts } from "../../../../recipeStorePortsFake.js";

const HOME = "/tmp/home";

/** A sink pair, so the verb's output is a value rather than something written to a terminal. */
const sink = (): { out: string[]; diagnostics: string[] } => ({ diagnostics: [], out: [] });

describe("parseRegisterResyncsArgs", () => {
  it("defaults to writing, into the caller's default home", () => {
    const parsed = unwrap(parseRegisterResyncsArgs({ defaultHome: HOME, rest: [] }));
    expect(parsed).toEqual({ dryRun: false, home: HOME, json: false });
  });

  it("reads every flag it advertises", () => {
    const parsed = unwrap(
      parseRegisterResyncsArgs({
        defaultHome: HOME,
        rest: ["--dry-run", "--json", "--home", "/elsewhere"],
      }),
    );
    expect(parsed).toEqual({ dryRun: true, home: "/elsewhere", json: true });
  });

  it("refuses a flag it does not know rather than ignoring it", () => {
    expect(unwrapErr(parseRegisterResyncsArgs({ defaultHome: HOME, rest: ["--nope"] }))).toEqual([
      "unknown flag: --nope",
    ]);
  });
});

describe("registerResyncsLines", () => {
  it("prints one line per row that is not already correct, and never one per unchanged row", () => {
    const lines = registerResyncsLines({
      dryRun: false,
      plan: {
        changes: [
          { action: "create", definition: null, reason: null, recipeId: "resync-atlas-a" },
          { action: "unchanged", definition: null, reason: null, recipeId: "resync-atlas-b" },
          { action: "unchanged", definition: null, reason: null, recipeId: "resync-atlas-c" },
        ],
        retiredOnInstall: [],
      },
      problems: [],
    });
    expect(lines).toEqual([
      "resync-atlas-a · did create",
      "automation register-resyncs · 1 created · 0 updated · 2 unchanged · 0 delisted · 0 conflict(s) · 0 retired on this install",
    ]);
  });

  it("carries a conflict's own reason onto its line", () => {
    const lines = registerResyncsLines({
      dryRun: false,
      plan: {
        changes: [{ action: "conflict", definition: null, reason: "argv was hand-edited", recipeId: "resync-atlas-a" }],
        retiredOnInstall: [],
      },
      problems: [],
    });
    expect(lines[0]).toBe("resync-atlas-a · did conflict · argv was hand-edited");
  });

  it("names a retired target's leftover file as delisted, and counts the target apart from the file", () => {
    const lines = registerResyncsLines({
      dryRun: true,
      plan: {
        changes: [
          { action: "delist", definition: null, reason: "retired on this install", recipeId: "resync-atlas-a" },
        ],
        retiredOnInstall: ["resync-atlas-a"],
      },
      problems: [],
    });
    expect(lines).toEqual([
      "resync-atlas-a · would delist · retired on this install",
      "automation register-resyncs · 0 created · 0 updated · 0 unchanged · 1 delisted · 0 conflict(s) · " +
        "1 retired on this install · DRY RUN, nothing written",
    ]);
  });

  it("says `would` and marks the tally when nothing was written", () => {
    const lines = registerResyncsLines({
      dryRun: true,
      plan: {
        changes: [{ action: "create", definition: null, reason: null, recipeId: "resync-atlas-a" }],
        retiredOnInstall: [],
      },
      problems: [],
    });
    expect(lines[0]).toBe("resync-atlas-a · would create");
    expect(lines[1]).toContain("DRY RUN, nothing written");
  });

  it("prints a roster problem beside the tally rather than instead of it", () => {
    const lines = registerResyncsLines({
      dryRun: true,
      plan: { changes: [], retiredOnInstall: [] },
      problems: ["atlas vanta: carries a placeholder"],
    });
    expect(lines[0]).toBe("roster problem · atlas vanta: carries a placeholder");
    expect(lines[1]).toContain("0 created");
  });
});

/** The verb's edges over one in-memory bundle, both sinks collected. */
const edges = ({
  out,
  diagnostics,
  recipe,
}: {
  out: string[];
  diagnostics: string[];
  recipe: RecipeStorePorts;
}): RegisterResyncsDeps => ({
  recipe,
  writeDiagnostic: (line) => diagnostics.push(line),
  writeOut: (line) => out.push(line),
});

describe("runRegisterResyncs", () => {
  it("prints its usage and writes nothing for --help", async () => {
    const { out, diagnostics } = sink();
    const code = await runRegisterResyncs({
      argv: ["node", "slopweaver", "recipe", "register-resyncs", "--help"],
      deps: edges({ diagnostics, out, recipe: memoryRecipeStorePorts() }),
    });
    expect(code).toBe(0);
    expect(out[0]).toContain("usage: slopweaver automation register-resyncs");
  });

  // The defect, written as it happened: with `resync-atlas-airtable` in this registry, this pass printed
  // `resync-atlas-airtable · would create`, so the row the install wanted read only on demand was written first.
  it("plans no create for a managed row the install retired, and counts it on the tally", async () => {
    const home = mkdtempSync(join(tmpdir(), "register-resyncs-"));
    try {
      const recipe = memoryRecipeStorePorts();
      unwrap(
        await writeAutomationRetirements({
          entries: [
            {
              anchor: "talk-call:acme#turn_1",
              recipeId: "resync-atlas-airtable",
              retiredAtIso: "2026-11-03T08:00:00.000Z",
              why: "read only on demand on this install",
              words: "only when I ask",
            },
          ],
          expectedRevision: undefined,
          home,
          retirements: recipe.retirements,
        }),
      );
      const { out, diagnostics } = sink();
      await runRegisterResyncs({
        argv: ["node", "slopweaver", "recipe", "register-resyncs", "--dry-run", "--home", home],
        deps: edges({ diagnostics, out, recipe }),
      });

      // The witness that the input carries the retired target: this build's roster derives a row for it.
      const derived = (await readResyncRoster({ home, protection: NO_PROTECTION })).policies.map(
        (policy) => policy.recipeId,
      );
      expect(derived).toContain("resync-atlas-airtable");
      expect(out.filter((line) => line.startsWith("resync-atlas-airtable"))).toEqual([]);
      expect(out.at(-1)).toContain("· 1 retired on this install · DRY RUN, nothing written");
      // Every OTHER derived row is still a create, exactly.
      expect(out.filter((line) => line.endsWith("· would create"))).toEqual(
        derived
          .filter((recipeId) => recipeId !== "resync-atlas-airtable")
          .toSorted()
          .map((recipeId) => `${recipeId} · would create`),
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  it("refuses the whole pass, writing nothing, when the retirement registry will not read", async () => {
    const home = mkdtempSync(join(tmpdir(), "register-resyncs-"));
    try {
      const registry = stateHomePaths({ home }).live.recipe.retirementsJson;
      mkdirSync(dirname(registry), { recursive: true });
      writeFileSync(registry, "{ not json");
      const { out, diagnostics } = sink();
      const recipe = memoryRecipeStorePorts();
      const code = await runRegisterResyncs({
        argv: ["node", "slopweaver", "recipe", "register-resyncs", "--home", home],
        deps: edges({ diagnostics, out, recipe }),
      });

      expect(code).toBe(1);
      expect(out).toEqual([]);
      expect(diagnostics[0]).toContain("nothing planned or written");
      expect(unwrap(await recipe.resyncOwned.read({ home }))).toEqual({ recipeIds: [], revision: undefined });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  it("refuses the whole pass, planning nothing, when the ownership record will not read", async () => {
    const home = mkdtempSync(join(tmpdir(), "register-resyncs-"));
    try {
      const owned = stateHomePaths({ home }).live.recipe.resyncOwnedJson;
      mkdirSync(dirname(owned), { recursive: true });
      writeFileSync(owned, "{ not json");
      const { out, diagnostics } = sink();
      const code = await runRegisterResyncs({
        argv: ["node", "slopweaver", "recipe", "register-resyncs", "--dry-run", "--home", home],
        deps: edges({ diagnostics, out, recipe: memoryRecipeStorePorts() }),
      });

      expect(code).toBe(1);
      expect(out).toEqual([]);
      expect(diagnostics[0]).toContain("the resync ownership record at live/recipe/resync-owned.json is not one");
      expect(diagnostics[0]).toContain("nothing planned or written");
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  it("refuses an unknown flag with the usage exit code, touching no home", async () => {
    const { out, diagnostics } = sink();
    const code = await runRegisterResyncs({
      argv: ["node", "slopweaver", "recipe", "register-resyncs", "--nope"],
      deps: edges({ diagnostics, out, recipe: memoryRecipeStorePorts() }),
    });
    expect(code).toBe(2);
    expect(out).toEqual([]);
  });
});
