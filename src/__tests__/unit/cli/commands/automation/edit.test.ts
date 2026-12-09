/**
 * `automation edit` over the in-memory definitions register (`../../../../keyedRegisterFake.ts`): the real port, the
 * real register orchestration and the real one-time import, the database alone swapped. An edit writes by one
 * compare-and-set and prints exactly the fields it moved; a dry run, a refused edit, a lost compare-and-set and a
 * store outage each write nothing, and the lost compare-and-set is not retried. The home is a throwaway, written only
 * by the definition hold lock a real edit takes.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { operationLockDir } from "../../../../../admit/operationLockPath.js";
import { type EditDeps, editAutomation } from "../../../../../cli/commands/automation/edit.js";
import { parseEditArgs } from "../../../../../cli/commands/automation/editArgs.js";
import { AutomationEditErrors } from "../../../../../cli/commands/automation/editErrors.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../cli/exitCodes.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { RecipeError } from "../../../../../live/automation/errors.js";
import type { InMemoryKeyedRegister } from "../../../../keyedRegisterFake.js";
import { memoryRecipeDefinitionPort, memoryRecipeDefinitionRegister } from "../../../../recipeStore/definitionFake.js";

const RECIPE = "acme-digest";
const NOW = "2026-12-09T10:00:00.000Z";

/** A runnable row the store holds before each case. */
const ROW = {
  cadence: "0 9 * * *",
  destination: { kind: "slack" },
  effect: "read",
  enabled: true,
  kind: "verb-run",
  params: { argv: ["slack", "read"], question: "what changed?" },
  recipeId: RECIPE,
  schemaVersion: 1,
};

let home = "";
let register: InMemoryKeyedRegister<unknown, RecipeError> = memoryRecipeDefinitionRegister();

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "edit-"));
  register = memoryRecipeDefinitionRegister();
  unwrap(await memoryRecipeDefinitionPort({ register }).create({ document: ROW, home, recipeId: RECIPE }));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Plain recording edges over this case's register. */
function edges(): { readonly deps: EditDeps; readonly out: string[]; readonly diagnostics: string[] } {
  const out: string[] = [];
  const diagnostics: string[] = [];
  return {
    deps: {
      definitions: memoryRecipeDefinitionPort({ register }),
      now: () => NOW,
      writeDiagnostic: (line) => diagnostics.push(line),
      writeOut: (line) => out.push(line),
    },
    diagnostics,
    out,
  };
}

/** Run the verb over one argv tail, parsed by the real parser. */
async function run({ rest, deps }: { rest: readonly string[]; deps: EditDeps }): Promise<number> {
  return editAutomation({
    deps,
    options: unwrap(parseEditArgs({ defaultHome: "/unused", rest: [...rest, "--home", home] })),
  });
}

/** The stored row's document and revision. */
function stored(): { readonly document: unknown; readonly revision: number } {
  const row = register.store.rows.get(RECIPE)!;
  return { document: row.document, revision: row.revision };
}

describe("parseEditArgs", () => {
  it("reads every --set and --unset in order, then the anchored change", () => {
    const options = unwrap(
      parseEditArgs({
        defaultHome: "/h",
        rest: [
          RECIPE,
          "--set",
          "params.a=1",
          "--unset",
          "params.b",
          "--set",
          "params.c=2",
          "--clear-hold",
          "--run-slug",
          "lift-it",
        ],
      }),
    );
    expect(options).toEqual({
      dryRun: false,
      edits: [
        { kind: "set", path: ["params", "a"], value: 1 },
        { kind: "set", path: ["params", "c"], value: 2 },
        { kind: "unset", path: ["params", "b"] },
        { anchor: { runSlug: "lift-it" }, kind: "clear-hold" },
      ],
      home: "/h",
      recipeId: RECIPE,
    });
  });

  it("refuses no change, an unanchored approval, two anchors, half an anchor, and an anchor with nothing to anchor", () => {
    const why = (rest: string[]): string =>
      unwrapErr(parseEditArgs({ defaultHome: "/h", rest: [RECIPE, ...rest] })).message;
    expect(why([])).toBe(
      "automation edit asks for no change: give --set, --unset, --approve-channel, --revoke-channel or --clear-hold",
    );
    expect(why(["--approve-channel", "C0TEAM"])).toBe(
      "automation edit needs the anchor of the owner's word: --run-slug for their Queue answer, or --dm-channel and " +
        "--ts for their message",
    );
    expect(why(["--clear-hold", "--run-slug", "a", "--ts", "1.2"])).toBe(
      "automation edit names two anchors: --run-slug, or --dm-channel and --ts, never both",
    );
    expect(why(["--clear-hold", "--dm-channel", "D0OWNER"])).toBe(
      "automation edit needs both --dm-channel and --ts to name one message",
    );
    expect(why(["--set", "params.a=1", "--run-slug", "a"])).toBe(
      "automation edit was given an anchor and nothing to anchor: it goes with --approve-channel or --clear-hold",
    );
  });
});

describe("editAutomation", () => {
  it("writes a params edit by one compare-and-set and prints exactly the field it moved", async () => {
    const edge = edges();
    expect(await run({ deps: edge.deps, rest: [RECIPE, "--set", 'params.question="what broke?"'] })).toBe(EXIT_OK);
    expect(stored()).toEqual({ document: { ...ROW, params: { ...ROW.params, question: "what broke?" } }, revision: 2 });
    expect(edge.out).toEqual([
      `automation edit · ${RECIPE} · params.question: "what changed?" → "what broke?"`,
      `automation edit · EDITED ${RECIPE} · revision 1 → 2`,
    ]);
  });

  it("writes a cadence, a destination and an unset together", async () => {
    const edge = edges();
    const rest = [
      RECIPE,
      "--set",
      'cadence="30 8 * * 1-5"',
      "--set",
      'destination={"kind":"local-page"}',
      "--unset",
      "params.argv",
    ];
    expect(await run({ deps: edge.deps, rest })).toBe(EXIT_OK);
    expect(stored().document).toEqual({
      ...ROW,
      cadence: "30 8 * * 1-5",
      destination: { kind: "local-page" },
      params: { question: "what changed?" },
    });
  });

  it("records a channel approval on the owner's DM message", async () => {
    const edge = edges();
    const rest = [RECIPE, "--approve-channel", "C0TEAM", "--dm-channel", "D0OWNER", "--ts", "1765270800.000100"];
    expect(await run({ deps: edge.deps, rest })).toBe(EXIT_OK);
    expect(stored().document).toEqual({
      ...ROW,
      channelApprovals: [{ atIso: NOW, channel: "C0TEAM", dmChannel: "D0OWNER", ts: "1765270800.000100" }],
    });
    expect(edge.out[0]).toBe(
      `automation edit · ${RECIPE} · channelApprovals: (absent) → ` +
        `[{"atIso":"${NOW}","channel":"C0TEAM","dmChannel":"D0OWNER","ts":"1765270800.000100"}]`,
    );
  });

  it("refuses an invalid edit, naming the field, and writes nothing", async () => {
    const edge = edges();
    const writes = register.store.writes;
    expect(await run({ deps: edge.deps, rest: [RECIPE, "--set", 'onMissed="sometimes"'] })).toBe(EXIT_ERROR);
    expect(edge.diagnostics).toEqual([
      `automation edit · the edit leaves recipe '${RECIPE}' a definition this build refuses — onMissed: Invalid ` +
        'option: expected one of "skip"|"backfill"; nothing was written',
    ]);
    expect(stored()).toEqual({ document: ROW, revision: 1 });
    expect(register.store.writes).toBe(writes);
  });

  it("refuses a generic edit of enabled, routing it to the switch verbs", async () => {
    const edge = edges();
    expect(await run({ deps: edge.deps, rest: [RECIPE, "--set", "enabled=false"] })).toBe(EXIT_ERROR);
    expect(edge.diagnostics[0]).toContain("`enabled` is not written by a generic edit: `slopweaver automation enable`");
    expect(stored().revision).toBe(1);
  });

  it("refuses a lost compare-and-set as another write landing first, and does not retry it", async () => {
    const edge = edges();
    const writes = register.store.writes;
    register.failNext({ code: "revisionConflict" });
    expect(await run({ deps: edge.deps, rest: [RECIPE, "--set", 'cadence="0 7 * * *"'] })).toBe(EXIT_ERROR);
    expect(edge.diagnostics).toEqual([
      `automation edit · another write landed on recipe '${RECIPE}' first (this edit read revision 1); nothing was ` +
        "written and nothing is retried — run the edit again to judge it against the row as it stands now",
    ]);
    expect(register.store.writes).toBe(writes + 1);
    expect(stored()).toEqual({ document: ROW, revision: 1 });
  });

  it("previews a dry run: prints the change, writes no row and takes no lock", async () => {
    const edge = edges();
    const writes = register.store.writes;
    expect(await run({ deps: edge.deps, rest: [RECIPE, "--set", 'cadence="0 7 * * *"', "--dry-run"] })).toBe(EXIT_OK);
    expect(edge.out).toEqual([
      `automation edit · ${RECIPE} · cadence: "0 9 * * *" → "0 7 * * *"`,
      "automation edit · dry run: nothing written",
    ]);
    expect(register.store.writes).toBe(writes);
    expect(stored()).toEqual({ document: ROW, revision: 1 });
    expect(existsSync(operationLockDir({ home }))).toBe(false);
  });

  it("refuses a store outage as the store's own refusal, with no file read in its place", async () => {
    const edge = edges();
    register.failNext({ code: "storeUnavailable" });
    expect(await run({ deps: edge.deps, rest: [RECIPE, "--set", 'cadence="0 7 * * *"'] })).toBe(EXIT_ERROR);
    expect(edge.diagnostics[0]).toContain(
      "automation edit · the store could not be opened for the recipe definitions register",
    );
    expect(edge.diagnostics[0]).toContain("nothing was read from or written to the retired file");
    expect(edge.diagnostics[0]).toContain("— nothing changed");
    expect(stored()).toEqual({ document: ROW, revision: 1 });
  });

  it("refuses a recipe the register does not hold, and changes nothing for an edit already as asked", async () => {
    const absent = edges();
    expect(await run({ deps: absent.deps, rest: ["no-such-row", "--set", "params.a=1"] })).toBe(EXIT_ERROR);
    expect(absent.diagnostics).toEqual([
      `automation edit · ${AutomationEditErrors.rowAbsent({ recipeId: "no-such-row" }).message}`,
    ]);
    expect(absent.diagnostics[0]).toContain("holds no row 'no-such-row', so there is nothing to edit");
    const same = edges();
    expect(await run({ deps: same.deps, rest: [RECIPE, "--set", 'cadence="0 9 * * *"'] })).toBe(EXIT_OK);
    expect(same.out).toEqual([`automation edit · ${RECIPE} · already reads as asked · nothing written`]);
    expect(stored().revision).toBe(1);
  });
});
