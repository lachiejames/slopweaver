/**
 * The effectful half of `automation enable`/`disable` (`live/automation/rowSwitchStore.ts`) over in-memory registers:
 * a definition row read as both its raw object and its parsed row, `enabled` written onto that raw object with every
 * other key carried by one compare-and-set, and the switch journal appended one line at a time.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { RECIPE_DEFINITION_SCHEMA_VERSION } from "../../../../live/automation/definition.js";
import { AutomationSwitchRuleErrors } from "../../../../live/automation/rowSwitch.js";
import {
  appendAutomationSwitch,
  readDefinitionForSwitch,
  writeDefinitionEnabled,
} from "../../../../live/automation/rowSwitchStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../ledgerFake.js";
import { memoryRecipeDefinitionPort, memoryRecipeDefinitionRegister } from "../../../recipeStore/definitionFake.js";
import { memoryRowSwitchLedger, memoryRowSwitchPort } from "../../../recipeStore/rowSwitchFake.js";

const ROW = "publication-audit-daily";

/** A definition file's object, carrying one key this build does not know. */
const RAW = {
  cadence: "45 5 * * *",
  destination: { kind: "local-atlas" },
  effect: "read",
  enabled: false,
  kind: "verb-run",
  laterBuildKey: "kept",
  onMissed: "skip",
  params: { argv: ["publication", "audit"] },
  recipeId: ROW,
  schemaVersion: RECIPE_DEFINITION_SCHEMA_VERSION,
};

const ENTRY = {
  anchor: "talk-call:acme#typed-owner-1",
  enabled: true,
  recipeId: ROW,
  switchedAtIso: "2026-11-21T10:30:00.000Z",
  why: "asked for the daily audit",
  words: "turn the publication audit on",
};

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "switch-store-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Seed the RETIRED definitions directory with one file under the row's name, which the register imports on its first
 * read, and answer the definitions port over a fresh in-memory register.
 */
function definitionsHolding({ text }: { text: string }): {
  readonly definitions: ReturnType<typeof memoryRecipeDefinitionPort>;
  readonly register: ReturnType<typeof memoryRecipeDefinitionRegister>;
} {
  const dir = stateHomePaths({ home }).live.recipe.definitionsDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${ROW}.json`), text);
  const register = memoryRecipeDefinitionRegister();
  return { definitions: memoryRecipeDefinitionPort({ register }), register };
}

describe("readDefinitionForSwitch", () => {
  it("answers the raw object, unknown key and all, and the row it parses to", async () => {
    const { definitions } = definitionsHolding({ text: JSON.stringify(RAW) });

    const read = unwrap(await readDefinitionForSwitch({ definitions, home, recipeId: ROW }));

    expect(read.raw).toEqual(RAW);
    expect([read.definition.recipeId, read.definition.enabled, read.definition.cadence, read.revision]).toEqual([
      ROW,
      false,
      "45 5 * * *",
      1,
    ]);
  });

  it("refuses a row that is not an object, one that does not parse, and a recipe the register holds no row for", async () => {
    const notObject = await readDefinitionForSwitch({
      definitions: definitionsHolding({ text: "[1]" }).definitions,
      home,
      recipeId: ROW,
    });
    const unparsed = await readDefinitionForSwitch({
      definitions: definitionsHolding({ text: JSON.stringify({ recipeId: ROW }) }).definitions,
      home,
      recipeId: ROW,
    });
    const absent = await readDefinitionForSwitch({
      definitions: definitionsHolding({ text: JSON.stringify(RAW) }).definitions,
      home,
      recipeId: "worktree-prune",
    });

    expect(notObject._unsafeUnwrapErr().code).toBe("SWITCH_DEFINITION_NOT_WRITTEN");
    expect(notObject._unsafeUnwrapErr().detail).toBe("the row is not a JSON object");
    expect(unparsed._unsafeUnwrapErr().detail).toContain("it does not parse: ");
    expect(absent._unsafeUnwrapErr().detail).toBe("the register holds no such row");
  });
});

describe("writeDefinitionEnabled", () => {
  it("writes only `enabled`, carrying every other key as it parsed, by one compare-and-set", async () => {
    const { definitions, register } = definitionsHolding({ text: JSON.stringify(RAW) });
    const read = unwrap(await readDefinitionForSwitch({ definitions, home, recipeId: ROW }));
    const writesBefore = register.store.writes;

    unwrap(await writeDefinitionEnabled({ definitions, enabled: true, home, read, recipeId: ROW }));

    expect(unwrap(await definitions.get({ home, recipeId: ROW }))!.document).toEqual({ ...RAW, enabled: true });
    expect(register.store.writes - writesBefore).toBe(1);
  });

  it("refuses a value JSON cannot write back as it parsed, leaving the row as it was", async () => {
    const text = JSON.stringify(RAW).replace('"laterBuildKey":"kept"', '"negativeZero":-0,"pastDouble":1e400');
    const { definitions } = definitionsHolding({ text });
    const read = unwrap(await readDefinitionForSwitch({ definitions, home, recipeId: ROW }));

    const written = await writeDefinitionEnabled({ definitions, enabled: true, home, read, recipeId: ROW });

    expect(Object.is(read.raw["negativeZero"], -0)).toBe(true);
    expect(read.raw["pastDouble"]).toBe(Number.POSITIVE_INFINITY);
    expect(written._unsafeUnwrapErr().code).toBe("SWITCH_DEFINITION_NOT_WRITTEN");
    expect(written._unsafeUnwrapErr().detail).toBe(
      "a value in the row would not survive being written back (`-0`, or a number past double range)",
    );
    expect(unwrap(await definitions.get({ home, recipeId: ROW }))!.revision).toBe(1);
  });

  it("refuses, once and without retrying, a row another writer moved since it was read", async () => {
    const { definitions, register } = definitionsHolding({ text: JSON.stringify(RAW) });
    const read = unwrap(await readDefinitionForSwitch({ definitions, home, recipeId: ROW }));
    register.failNext({ code: "revisionConflict" });
    const writesBefore = register.store.writes;

    const written = await writeDefinitionEnabled({ definitions, enabled: true, home, read, recipeId: ROW });

    expect(written._unsafeUnwrapErr().code).toBe("SWITCH_DEFINITION_NOT_WRITTEN");
    expect(written._unsafeUnwrapErr().detail).toContain(`${ROW} moved under this write (expected revision 1)`);
    expect(register.store.writes - writesBefore).toBe(1);
    expect(unwrap(await definitions.get({ home, recipeId: ROW }))!.document).toEqual(RAW);
  });
});

/** Every line the journal holds, as the text it was appended as. */
function journalLines({ ledger }: { ledger: ReturnType<typeof memoryRowSwitchLedger> }): readonly string[] {
  return ledger.store.lines.map((line) => line.line.toString("utf8"));
}

describe("appendAutomationSwitch", () => {
  it("appends one line per switch to the store's journal, in order", async () => {
    const ledger = memoryRowSwitchLedger();
    const switches = memoryRowSwitchPort({ ledger });
    unwrap(await appendAutomationSwitch({ entry: ENTRY, home, switches }));
    unwrap(await appendAutomationSwitch({ entry: { ...ENTRY, enabled: false }, home, switches }));

    expect(journalLines({ ledger }).map((line) => JSON.parse(line) as unknown)).toEqual([
      ENTRY,
      { ...ENTRY, enabled: false },
    ]);
  });

  it("imports the retired journal line for line once, ahead of the first append, and never reads it again", async () => {
    const path = stateHomePaths({ home }).live.recipe.switchesJsonl;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ENTRY)}\n{torn\n`, "utf8");
    const ledger = memoryRowSwitchLedger();
    const switches = memoryRowSwitchPort({ ledger });

    unwrap(await appendAutomationSwitch({ entry: { ...ENTRY, enabled: false }, home, switches }));
    writeFileSync(path, `${JSON.stringify({ ...ENTRY, why: "a later edit" })}\n`, "utf8");
    unwrap(await appendAutomationSwitch({ entry: ENTRY, home, switches }));

    expect(journalLines({ ledger })).toEqual([
      JSON.stringify(ENTRY),
      "{torn",
      JSON.stringify({ ...ENTRY, enabled: false }),
      JSON.stringify(ENTRY),
    ]);
  });

  it("refuses an append on a store that is down as the journal not taking its line, never touching the file", async () => {
    const path = stateHomePaths({ home }).live.recipe.switchesJsonl;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ENTRY)}\n`, "utf8");
    const ledger = memoryRowSwitchLedger();
    ledger.failNext({ code: "storeUnavailable" });

    const appended = await appendAutomationSwitch({ entry: ENTRY, home, switches: memoryRowSwitchPort({ ledger }) });

    expect(unwrapErr(appended)).toEqual(
      AutomationSwitchRuleErrors.journalUnwritable({
        detail: `the store could not be opened: ${LEDGER_FAKE_OUTAGE_REASON} — run \`slopweaver store status\``,
        path: "the store's recipe-switches ledger",
      }),
    );
    expect(journalLines({ ledger })).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify(ENTRY)}\n`);
  });

  it("refuses an import of a retired journal path it cannot read as a file", async () => {
    mkdirSync(stateHomePaths({ home }).live.recipe.switchesJsonl, { recursive: true });

    const appended = await appendAutomationSwitch({ entry: ENTRY, home, switches: memoryRowSwitchPort() });

    expect(unwrapErr(appended).code).toBe("SWITCH_JOURNAL_IMPORT_UNREADABLE");
  });
});
