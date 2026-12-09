/**
 * `live/automation/approvedChannels.ts` over the definitions port and its in-memory register — the effectful shell
 * the door's half of owner turn 000-06 reads. Rows are seeded as the retired definition files under a throwaway home,
 * which the port imports once exactly as an install with an empty store does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { approvedScheduledChannelsOf } from "../../../../live/automation/approvedChannels.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION } from "../../../../live/automation/definition.js";
import { memoryRecipeDefinitionPort, memoryRecipeDefinitionRegister } from "../../../recipeStore/definitionFake.js";

const homes: string[] = [];

afterEach(() => {
  homes.splice(0).forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
});

/** A home carrying the given retired definition files, as the one-time import reads them. */
function homeWith({ rows }: { rows: readonly Record<string, unknown>[] }): string {
  const home = mkdtempSync(join(tmpdir(), "ac-"));
  homes.push(home);
  const dir = join(home, "live", "recipe", "definitions");
  mkdirSync(dir, { recursive: true });
  rows.forEach((entry, index) => {
    writeFileSync(join(dir, `row-${String(index)}.json`), JSON.stringify(entry), "utf8");
  });
  return home;
}

/** One parsable row, overridable field by field. */
function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cadence: "0 9 * * *",
    destination: { kind: "slack" },
    effect: "read-write",
    kind: "verb-run",
    params: { argv: ["atlas", "freshness"] },
    recipeId: "atlas-rolling-window",
    schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
    ...over,
  };
}

/** One recorded approval, overridable field by field. */
function approval(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    atIso: "2026-09-21T04:00:00.000Z",
    channel: "C0TEAM",
    dmChannel: "D0SYNOWNERDM",
    ts: "1758424800.000100",
    ...over,
  };
}

describe("approvedScheduledChannelsOf", () => {
  it("answers an EMPTY list for a home with no definitions at all", async () => {
    const home = mkdtempSync(join(tmpdir(), "ac-"));
    homes.push(home);
    expect(unwrap(await approvedScheduledChannelsOf({ definitions: memoryRecipeDefinitionPort(), home }))).toEqual([]);
  });

  it("answers an EMPTY list when no row records an approval, so nothing public is admitted by default", async () => {
    const home = homeWith({ rows: [row()] });
    expect(unwrap(await approvedScheduledChannelsOf({ definitions: memoryRecipeDefinitionPort(), home }))).toEqual([]);
  });

  it("reads a row's approved channel back", async () => {
    const home = homeWith({ rows: [row({ channelApprovals: [approval()] })] });
    expect(unwrap(await approvedScheduledChannelsOf({ definitions: memoryRecipeDefinitionPort(), home }))).toEqual([
      "C0TEAM",
    ]);
  });

  it("dedupes one channel two rows approve, and sorts so a refusal reads the same on two runs", async () => {
    const home = homeWith({
      rows: [
        row({ channelApprovals: [approval({ channel: "C0ZED" }), approval()] }),
        row({ channelApprovals: [approval()], recipeId: "second-row" }),
      ],
    });
    expect(unwrap(await approvedScheduledChannelsOf({ definitions: memoryRecipeDefinitionPort(), home }))).toEqual([
      "C0TEAM",
      "C0ZED",
    ]);
  });

  it("gives a row nobody can parse no approval at all, while a good row beside it still counts", async () => {
    const home = homeWith({
      rows: [
        row({ channelApprovals: [approval()] }),
        row({ channelApprovals: [approval({ channel: "C0NEVER" })], kind: "retired-kind", recipeId: "wrong-row" }),
      ],
    });
    expect(unwrap(await approvedScheduledChannelsOf({ definitions: memoryRecipeDefinitionPort(), home }))).toEqual([
      "C0TEAM",
    ]);
  });

  it("answers a store outage as the refusal it is, never as an empty list", async () => {
    const home = homeWith({ rows: [row({ channelApprovals: [approval()] })] });
    const register = memoryRecipeDefinitionRegister();
    register.failNext({ code: "storeUnavailable" });

    const read = await approvedScheduledChannelsOf({ definitions: memoryRecipeDefinitionPort({ register }), home });

    expect(unwrapErr(read)).toContain("the store could not be opened for the recipe definitions register");
  });
});
