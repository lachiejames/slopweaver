/**
 * `automation enable` and `automation disable` over a throwaway home seeded by the real `register-standing`: a switch
 * writes ONE key and journals one line, a dry run and a repeat write nothing, a held row refuses an enable and takes a
 * disable, and `register-standing` leaves a switched row as it stands. `readRecord` is a plain function returning a
 * fixed record, never a mock.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { registerStandingRows } from "../../../../../cli/commands/automation/registerStanding.js";
import { type SwitchDeps, switchAutomation } from "../../../../../cli/commands/automation/switch.js";
import { parseSwitchArgs, type SwitchOptions } from "../../../../../cli/commands/automation/switchArgs.js";
import { err, ok, unwrap } from "../../../../../lib/result.js";
import { parseRecipeDefinition } from "../../../../../live/automation/definition.js";
import { judgeRecipeDue } from "../../../../../live/automation/definitionDue.js";
import { placeFailureHold } from "../../../../../live/automation/failureHoldStore.js";
import type { RecipeStorePorts } from "../../../../../live/automation/ports.js";
import { addAutomationRetirement, writeAutomationRetirements } from "../../../../../live/automation/retirementStore.js";
import { ledgerLineText } from "../../../../../store/ledgerRegister.js";
import { memoryRowSwitchLedger, memoryRowSwitchPort } from "../../../../recipeStore/rowSwitchFake.js";
import { memoryRecipeStorePorts } from "../../../../recipeStorePortsFake.js";

const ANCHOR = "talk-call:acme#typed-owner-1";
const RECORD = "Yes, turn the publication audit on. It should run every morning.";
const WORDS = "Yes, turn the publication audit on";
const WHY = "the owner asked for the daily publication audit to run";
const NOW = "2026-11-21T10:30:00.000Z";
const ROW = "publication-audit-daily";

/** No home here declares a checkout, so no `origin` is ever asked. */
const NO_ORIGIN = (): undefined => undefined;

let home = "";
// The switch journal's in-memory ledger, so a case reads back what was journalled, and the recipe registers every
// verb of a test shares; both fresh for each test.
let switches = memoryRowSwitchLedger();
let store: RecipeStorePorts = memoryRecipeStorePorts();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "switch-"));
  switches = memoryRowSwitchLedger();
  store = memoryRecipeStorePorts({ overrides: { switches: memoryRowSwitchPort({ ledger: switches }) } });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Plain recording edges over a fixed record. */
function edges({ record = ok(RECORD) }: { record?: ReturnType<SwitchDeps["readRecord"]> } = {}): {
  readonly deps: SwitchDeps;
  readonly out: string[];
  readonly diagnostics: string[];
} {
  const out: string[] = [];
  const diagnostics: string[] = [];
  return {
    deps: {
      now: () => NOW,
      readRecord: () => record,
      recipe: store,
      writeDiagnostic: (line) => diagnostics.push(line),
      writeOut: (line) => out.push(line),
    },
    diagnostics,
    out,
  };
}

/** Seed the store with every declared standing row, as `register-standing` writes them. */
async function seed(): Promise<void> {
  const sink: string[] = [];
  await registerStandingRows({
    deps: {
      originOf: NO_ORIGIN,
      recipe: store,
      writeDiagnostic: (line) => sink.push(line),
      writeOut: (line) => sink.push(line),
    },
    options: { dryRun: false, home, json: false },
  });
}

/** The row's stored definition document, and its revision — which moves on every write. */
async function storedRow(): Promise<{ readonly document: Record<string, unknown>; readonly revision: number }> {
  const row = unwrap(await store.definitions.get({ home, recipeId: ROW }))!;
  return { document: row.document as Record<string, unknown>, revision: row.revision };
}

/** The row's definition as a parsed object. */
async function rowJson(): Promise<Record<string, unknown>> {
  return (await storedRow()).document;
}

/** Every path under the home, in one fixed order. */
function homeListing(): readonly string[] {
  return readdirSync(home, { encoding: "utf8", recursive: true }).toSorted((a, b) => a.localeCompare(b));
}

/** The journal's lines, decoded, in the order they were appended. */
async function journal(): Promise<readonly unknown[]> {
  const lines = unwrap(await switches.readAfter({ afterSeq: 0, home, limit: 1000, stream: undefined }));
  return lines.map((line) => JSON.parse(ledgerLineText({ line: line.line })!) as unknown);
}

/** Switch one row with the fixed word. */
function run({
  deps,
  direction,
  recipeId = ROW,
  dryRun = false,
}: {
  deps: SwitchDeps;
  direction: SwitchOptions["direction"];
  recipeId?: string;
  dryRun?: boolean;
}): Promise<number> {
  return switchAutomation({
    deps,
    options: { anchor: ANCHOR, direction, dryRun, home, recipeId, why: WHY, words: WORDS },
  });
}

describe("parseSwitchArgs", () => {
  it("reads one switch with its word, honouring --home and --dry-run", () => {
    const parsed = parseSwitchArgs({
      defaultHome: "/h",
      direction: "enable",
      rest: [ROW, "--anchor", ANCHOR, "--words", WORDS, "--why", WHY, "--dry-run", "--home", "/x"],
    });
    expect(unwrap(parsed)).toEqual({
      anchor: ANCHOR,
      direction: "enable",
      dryRun: true,
      home: "/x",
      recipeId: ROW,
      why: WHY,
      words: WORDS,
    });
  });

  it("refuses a switch missing --why, naming the verb", () => {
    const parsed = parseSwitchArgs({
      defaultHome: "/h",
      direction: "disable",
      rest: [ROW, "--anchor", ANCHOR, "--words", WORDS],
    });
    expect(parsed._unsafeUnwrapErr().code).toBe("ARGUMENT_MISSING");
    expect(parsed._unsafeUnwrapErr().message).toContain("automation disable needs --why");
  });

  it("refuses no recipe id, and two of them", () => {
    const flags = ["--anchor", ANCHOR, "--words", WORDS, "--why", WHY];
    expect(parseSwitchArgs({ defaultHome: "/h", direction: "enable", rest: flags })._unsafeUnwrapErr().code).toBe(
      "ARGUMENT_MISSING",
    );
    expect(
      parseSwitchArgs({ defaultHome: "/h", direction: "enable", rest: ["a", "b", ...flags] })._unsafeUnwrapErr()
        .message,
    ).toBe("automation enable needs the recipe id to switch, as its one positional argument");
  });
});

describe("switchAutomation", () => {
  it("enables a declared-off row by writing only `enabled`, and journals who asked", async () => {
    await seed();
    const before = await rowJson();
    const edge = edges();

    expect(await run({ deps: edge.deps, direction: "enable" })).toBe(0);

    expect(before["enabled"]).toBe(false);
    expect(await rowJson()).toEqual({ ...before, enabled: true });
    expect(await journal()).toEqual([
      { anchor: ANCHOR, enabled: true, recipeId: ROW, switchedAtIso: NOW, why: WHY, words: WORDS },
    ]);
    expect(edge.out).toEqual([
      `automation enable · ${ROW} · enabled: false → true · on ${ANCHOR} ("${WORDS}") · ${WHY}`,
      `automation enable · ENABLED ${ROW} · \`automation due\` then reads it on its cadence \`45 5 * * *\``,
    ]);
  });

  it("moves the real due verdict off `disabled` on enable, and back onto it on disable", async () => {
    await seed();
    const dueOf = async (): Promise<ReturnType<typeof judgeRecipeDue>> =>
      judgeRecipeDue({
        definition: unwrap(parseRecipeDefinition({ value: await rowJson() })),
        nowIso: NOW,
        run: null,
      });
    expect((await dueOf()).offReason).toBe("disabled");

    await run({ deps: edges().deps, direction: "enable" });
    expect((await dueOf()).offReason).toBe(undefined);

    await run({ deps: edges().deps, direction: "disable" });
    expect((await dueOf()).offReason).toBe("disabled");
    expect((await dueOf()).line).toBe(`recipe ${ROW} · parked · the row is disabled`);
  });

  it("previews a dry run and writes nothing", async () => {
    await seed();
    const before = await storedRow();
    const listing = homeListing();
    const edge = edges();

    expect(await run({ deps: edge.deps, direction: "enable", dryRun: true })).toBe(0);

    expect(await storedRow()).toEqual(before);
    expect(await journal()).toEqual([]);
    expect(homeListing()).toEqual(listing);
    expect(edge.out[1]).toBe(
      "automation enable · dry run: nothing written; once written, `automation due` then reads it on its cadence " +
        "`45 5 * * *`",
    );
  });

  it("changes and journals nothing when the row is already in that state", async () => {
    await seed();
    await run({ deps: edges().deps, direction: "enable" });
    rmSync(join(home, "ledgers"), { force: true, recursive: true });
    const before = await storedRow();
    const listing = homeListing();
    const edge = edges();

    expect(await run({ deps: edge.deps, direction: "enable" })).toBe(0);

    expect(await storedRow()).toEqual(before);
    expect(homeListing()).toEqual(listing);
    expect((await journal()).length).toBe(1);
    expect(edge.out).toEqual([`automation enable · ALREADY ENABLED ${ROW} · nothing written, nothing journalled`]);
  });

  it("disables an enabled row, and register-standing leaves the switched row as it stands", async () => {
    await seed();
    await run({ deps: edges().deps, direction: "enable" });
    const edge = edges();

    expect(await run({ deps: edge.deps, direction: "disable" })).toBe(0);
    await run({ deps: edges().deps, direction: "enable" });
    await seed();

    expect(edge.out[1]).toBe(`automation disable · DISABLED ${ROW} · \`automation due\` then reads it OFF · disabled`);
    expect((await rowJson())["enabled"]).toBe(true);
    expect((await journal()).map((line) => (line as { enabled: boolean }).enabled)).toEqual([true, false, true]);
  });

  it("refuses to enable a held row, changing nothing, and disables it", async () => {
    await seed();
    unwrap(
      await placeFailureHold({
        definitions: store.definitions,
        finding: "recipe-failing-audit",
        home,
        nowIso: NOW,
        reason: "a firing failed",
        recipeId: ROW,
      }),
    );
    const before = await storedRow();
    rmSync(join(home, "ledgers"), { force: true, recursive: true });
    const listing = homeListing();
    const refused = edges();

    expect(await run({ deps: refused.deps, direction: "enable" })).toBe(1);
    expect(await storedRow()).toEqual(before);
    expect(homeListing()).toEqual(listing);
    expect(refused.diagnostics[0]).toContain(`automation enable · ${ROW} carries a standing hold, which outranks`);

    await run({ deps: edges().deps, direction: "enable", recipeId: "worktree-prune" });
    const held = edges();
    unwrap(
      await placeFailureHold({
        definitions: store.definitions,
        finding: "recipe-failing-prune",
        home,
        nowIso: NOW,
        reason: "a firing failed",
        recipeId: "worktree-prune",
      }),
    );
    expect(await run({ deps: held.deps, direction: "disable", recipeId: "worktree-prune" })).toBe(0);
    expect(held.out[1]).toBe(
      "automation disable · DISABLED worktree-prune · `automation due` still reads it OFF · HELD, and it stays off " +
        "once that hold lifts",
    );
  });

  it("refuses words the owner's record does not hold, changing nothing", async () => {
    await seed();
    const before = await storedRow();
    const edge = edges({ record: ok("something else entirely") });

    expect(await run({ deps: edge.deps, direction: "enable" })).toBe(1);

    expect(await storedRow()).toEqual(before);
    expect(await journal()).toEqual([]);
    expect(edge.diagnostics[0]).toContain("--words is not, byte for byte, in the owner's record at");
  });

  it("refuses when the record does not read", async () => {
    await seed();
    const edge = edges({ record: err("no such turn") });

    expect(await run({ deps: edge.deps, direction: "enable" })).toBe(1);

    expect(edge.diagnostics).toEqual([`automation enable · their record at ${ANCHOR} did not read: no such turn`]);
  });

  it("refuses a row with no definition, naming register-standing", async () => {
    const edge = edges();

    expect(await run({ deps: edge.deps, direction: "enable" })).toBe(1);

    expect(edge.diagnostics[0]).toBe(
      `automation enable · ${ROW} has no definition on this install, so there is nothing to switch — a declared ` +
        "row is written by `slopweaver automation register-standing`; nothing changed",
    );
  });

  it("refuses a retired row, naming its undo", async () => {
    await seed();
    const retired = addAutomationRetirement({
      current: [],
      retirement: { anchor: ANCHOR, recipeId: ROW, retiredAtIso: NOW, why: WHY, words: WORDS },
    });
    unwrap(
      await writeAutomationRetirements({
        entries: retired.retirements,
        expectedRevision: undefined,
        home,
        retirements: store.retirements,
      }),
    );
    const edge = edges();

    expect(await run({ deps: edge.deps, direction: "disable" })).toBe(1);

    expect(edge.diagnostics[0]).toContain(`\`slopweaver automation retire ${ROW} --undo\` gives it back`);
  });
});
