/**
 * `automation retire` over a throwaway home and one in-memory store per case, seeded by the real `register-standing`: a
 * retirement records the entry and removes the row, a repeat converges, `register-standing` does not write a retired
 * row back, and `--undo` gives it back. `readRecord` is a plain function returning a fixed record, never a mock.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { operationLockPath } from "../../../../../admit/operationLockPath.js";
import { registerStandingRows } from "../../../../../cli/commands/automation/registerStanding.js";
import { type RetireDeps, retireAutomation } from "../../../../../cli/commands/automation/retire.js";
import { parseRetireArgs } from "../../../../../cli/commands/automation/retireArgs.js";
import { wholeRecordText } from "../../../../../cli/commands/automation/retireWord.js";
import type { RawWords } from "../../../../../handover/hisWordsResolve.js";
import { err, ok, unwrap } from "../../../../../lib/result.js";
import { RECIPE_DEFINITION_HOLDS_LOCK_KEY } from "../../../../../live/automation/failureHoldStore.js";
import type { RecipeStorePorts } from "../../../../../live/automation/ports.js";
import {
  type AutomationRetirementRead,
  AutomationRetirementStoreErrors,
  readAutomationRetirements,
} from "../../../../../live/automation/retirementStore.js";
import { memoryRecipeStorePorts } from "../../../../recipeStorePortsFake.js";

const ANCHOR = "talk-call:acme#turn_1";
const RECORD = "Thread chase only made sense for the acme install. So I'd expect all of those to be switched off.";
const WORDS = "So I'd expect all of those to be switched off";
const WHY = "chases threads in a workspace this install no longer serves";

/** No home here declares a checkout, so no `origin` is ever asked. */
const NO_ORIGIN = (): undefined => undefined;

let home = "";
let recipe: RecipeStorePorts = memoryRecipeStorePorts();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "retire-"));
  recipe = memoryRecipeStorePorts();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Plain recording edges over a fixed record and this case's store. */
function edges({ record = ok(RECORD) }: { record?: ReturnType<RetireDeps["readRecord"]> } = {}): {
  readonly deps: RetireDeps;
  readonly out: string[];
  readonly diagnostics: string[];
} {
  const out: string[] = [];
  const diagnostics: string[] = [];
  return {
    deps: {
      now: () => "2026-11-03T08:00:00.000Z",
      readRecord: () => record,
      recipe,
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
      recipe,
      writeDiagnostic: (line) => sink.push(line),
      writeOut: (line) => sink.push(line),
    },
    options: { dryRun: false, home, json: false },
  });
}

/** Whether the store holds a row for the chase recipe. */
async function chaseStored(): Promise<boolean> {
  return unwrap(await recipe.definitions.get({ home, recipeId: "thread-chase-daily" })) !== undefined;
}

/** The retirement registry as the store holds it. */
async function retirements(): Promise<AutomationRetirementRead> {
  return unwrap(await readAutomationRetirements({ home, retirements: recipe.retirements }));
}

/** Retire the chase row. */
function retireChase({ deps }: { deps: RetireDeps }): Promise<number> {
  return retireAutomation({
    deps,
    managedResyncIds: [],
    options: { anchor: ANCHOR, home, kind: "retire", recipeId: "thread-chase-daily", why: WHY, words: WORDS },
  });
}

// The record's text was kept whole whatever it said about cuts, so a relay made mid-stretch retired a row.
describe("wholeRecordText", () => {
  const WHOLE: RawWords = {
    atIso: "2026-11-03T07:59:00.000Z",
    context: { about: "", kind: "relay", triageRuling: null },
    headKnown: true,
    headLost: false,
    tailKnown: true,
    tailLost: false,
    text: RECORD,
    where: "console-voice",
  };
  const PART = "the record holds only part of what the owner said there — name the call's own stretch instead";
  const UNSAID = "the record predates saying whether the words were cut — name the call's own stretch instead";

  it("keeps a record that kept both ends, and refuses one that cut either end or does not say", () => {
    expect([
      wholeRecordText({ raw: WHOLE }),
      wholeRecordText({ raw: { ...WHOLE, tailLost: true } }),
      wholeRecordText({ raw: { ...WHOLE, headLost: true } }),
      wholeRecordText({ raw: { ...WHOLE, tailKnown: false } }),
      wholeRecordText({ raw: { ...WHOLE, headKnown: false } }),
    ]).toEqual([ok(RECORD), err(PART), err(PART), err(UNSAID), err(UNSAID)]);
  });
});

describe("parseRetireArgs", () => {
  it("reads a retirement with its word", () => {
    const parsed = parseRetireArgs({
      defaultHome: "/h",
      rest: ["thread-chase-daily", "--anchor", ANCHOR, "--words", WORDS, "--why", WHY],
    });
    expect(unwrap(parsed)).toEqual({
      anchor: ANCHOR,
      home: "/h",
      kind: "retire",
      recipeId: "thread-chase-daily",
      why: WHY,
      words: WORDS,
    });
  });

  it("reads an undo, honouring --home", () => {
    const parsed = parseRetireArgs({ defaultHome: "/h", rest: ["thread-chase-daily", "--undo", "--home", "/x"] });
    expect(unwrap(parsed)).toEqual({ home: "/x", kind: "undo", recipeId: "thread-chase-daily" });
  });

  it("refuses an undo carrying a word", () => {
    const parsed = parseRetireArgs({ defaultHome: "/h", rest: ["a", "--undo", "--why", WHY] });
    expect(parsed._unsafeUnwrapErr().code).toBe("FLAG_CONFLICT");
  });

  it("refuses a retirement missing --words", () => {
    const parsed = parseRetireArgs({ defaultHome: "/h", rest: ["a", "--anchor", ANCHOR, "--why", WHY] });
    expect(parsed._unsafeUnwrapErr().code).toBe("ARGUMENT_MISSING");
    expect(parsed._unsafeUnwrapErr().message).toContain("automation retire needs --words");
  });

  it("refuses no recipe id, and two of them", () => {
    expect(parseRetireArgs({ defaultHome: "/h", rest: ["--undo"] })._unsafeUnwrapErr().code).toBe("ARGUMENT_MISSING");
    expect(parseRetireArgs({ defaultHome: "/h", rest: ["a", "b", "--undo"] })._unsafeUnwrapErr().code).toBe(
      "ARGUMENT_MISSING",
    );
  });
});

describe("retireAutomation", () => {
  it("records the retirement and removes the row", async () => {
    await seed();
    expect(await chaseStored()).toBe(true);
    const edge = edges();

    expect(await retireChase({ deps: edge.deps })).toBe(0);

    expect(await chaseStored()).toBe(false);
    expect((await retirements()).retirements).toEqual([
      {
        anchor: ANCHOR,
        recipeId: "thread-chase-daily",
        retiredAtIso: "2026-11-03T08:00:00.000Z",
        why: WHY,
        words: WORDS,
      },
    ]);
    expect(edge.out[0]).toBe(
      `automation retire · RETIRED thread-chase-daily on this install · on ${ANCHOR} ("${WORDS}") · ${WHY}`,
    );
  });

  it("changes nothing when the definition hold lock is a symlink into another home", async () => {
    const other = mkdtempSync(join(tmpdir(), "retire-other-"));
    try {
      await seed();
      const lock = ({ at }: { at: string }): string =>
        operationLockPath({ home: at, key: RECIPE_DEFINITION_HOLDS_LOCK_KEY });
      mkdirSync(lock({ at: other }), { recursive: true });
      mkdirSync(dirname(lock({ at: home })), { recursive: true });
      symlinkSync(lock({ at: other }), lock({ at: home }));
      const edge = edges();

      expect(await retireChase({ deps: edge.deps })).toBe(1);

      expect(await chaseStored()).toBe(true);
      expect((await retirements()).kind).toBe("absent");
      expect(edge.out).toEqual([]);
      expect(edge.diagnostics[0]).toContain("not its own place in this home — nothing changed");
    } finally {
      rmSync(other, { force: true, recursive: true });
    }
  });

  it("converges on a repeat, keeping the first entry", async () => {
    await seed();
    await retireChase({ deps: edges().deps });
    const edge = edges();

    expect(await retireChase({ deps: edge.deps })).toBe(0);

    expect(edge.out).toEqual([
      `automation retire · ALREADY RETIRED thread-chase-daily on this install · on ${ANCHOR} ("${WORDS}") · ${WHY}`,
      "automation retire · thread-chase-daily had no definition on this install",
    ]);
  });

  it("is not undone by register-standing, which no longer declares the row", async () => {
    await seed();
    await retireChase({ deps: edges().deps });

    await seed();

    expect(await chaseStored()).toBe(false);
  });

  it("refuses words the owner's record does not hold, changing nothing", async () => {
    await seed();
    const edge = edges({ record: ok("something else entirely") });

    expect(await retireChase({ deps: edge.deps })).toBe(1);

    expect(await chaseStored()).toBe(true);
    expect((await retirements()).kind).toBe("absent");
    expect(edge.diagnostics[0]).toContain("--words is not, byte for byte, in the owner's record at");
  });

  it("refuses when the record does not read, changing nothing", async () => {
    await seed();
    const edge = edges({ record: err("no such turn") });

    expect(await retireChase({ deps: edge.deps })).toBe(1);

    expect(await chaseStored()).toBe(true);
    expect(edge.diagnostics).toEqual([`automation retire · their record at ${ANCHOR} did not read: no such turn`]);
  });

  it("refuses a row the install does not declare", async () => {
    const edge = edges();
    const exit = await retireAutomation({
      deps: edge.deps,
      managedResyncIds: [],
      options: { anchor: ANCHOR, home, kind: "retire", recipeId: "hand-written", why: WHY, words: WORDS },
    });
    expect(exit).toBe(1);
    expect(edge.diagnostics[0]).toContain(
      "hand-written is neither a standing row this install declares nor a resync row this build derives",
    );
  });

  // The other half of the off switch: before this, a resync id was refused here as not declared, so no install could
  // record that it wanted one atlas read only on demand before the registrar first created its row.
  it("retires a managed resync row the roster derives, before any row for it exists", async () => {
    const edge = edges();
    const exit = await retireAutomation({
      deps: edge.deps,
      managedResyncIds: ["resync-atlas-airtable"],
      options: { anchor: ANCHOR, home, kind: "retire", recipeId: "resync-atlas-airtable", why: WHY, words: WORDS },
    });

    expect(exit).toBe(0);
    expect((await retirements()).retirements.map((entry) => entry.recipeId)).toEqual(["resync-atlas-airtable"]);
    expect(edge.out[1]).toBe("automation retire · resync-atlas-airtable had no definition on this install");
  });

  it("refuses a retirement the store will not record, removing nothing", async () => {
    await seed();
    const edge = edges();
    const refusal = AutomationRetirementStoreErrors.storeUnavailable({ doing: "write the row", reason: "down" });
    recipe = {
      ...recipe,
      retirements: { read: recipe.retirements.read, replace: () => Promise.resolve(err(refusal)) },
    };

    expect(await retireChase({ deps: { ...edge.deps, recipe } })).toBe(1);

    expect(await chaseStored()).toBe(true);
    expect((await retirements()).kind).toBe("absent");
    expect(edge.diagnostics).toEqual([`automation retire · ${refusal.message} — nothing retired`]);
  });

  it("refuses a managed-looking resync id the roster does not derive", async () => {
    const edge = edges();
    const exit = await retireAutomation({
      deps: edge.deps,
      managedResyncIds: ["resync-atlas-airtable"],
      options: { anchor: ANCHOR, home, kind: "retire", recipeId: "resync-atlas-nowhere", why: WHY, words: WORDS },
    });
    expect(exit).toBe(1);
    expect(edge.diagnostics[0]).toContain("resync-atlas-nowhere is neither a standing row");
  });

  it("names register-resyncs as the restore when it undoes a resync retirement", async () => {
    await retireAutomation({
      deps: edges().deps,
      managedResyncIds: ["resync-atlas-airtable"],
      options: { anchor: ANCHOR, home, kind: "retire", recipeId: "resync-atlas-airtable", why: WHY, words: WORDS },
    });
    const edge = edges();

    const exit = await retireAutomation({
      deps: edge.deps,
      managedResyncIds: [],
      options: { home, kind: "undo", recipeId: "resync-atlas-airtable" },
    });

    expect(exit).toBe(0);
    expect(edge.out).toEqual([
      "automation retire --undo · UNRETIRED resync-atlas-airtable · its definition stays absent until " +
        "`slopweaver automation register-resyncs` writes the build's current row back",
    ]);
  });

  it("undoes a retirement, and register-standing writes the row back", async () => {
    await seed();
    await retireChase({ deps: edges().deps });
    const edge = edges();

    expect(
      await retireAutomation({
        deps: edge.deps,
        managedResyncIds: [],
        options: { home, kind: "undo", recipeId: "thread-chase-daily" },
      }),
    ).toBe(0);
    expect((await retirements()).retirements).toEqual([]);
    await seed();

    expect(await chaseStored()).toBe(true);
  });

  it("refuses to undo a row that is not retired", async () => {
    const edge = edges();
    const exit = await retireAutomation({
      deps: edge.deps,
      managedResyncIds: [],
      options: { home, kind: "undo", recipeId: "thread-chase-daily" },
    });
    expect(exit).toBe(1);
    expect(edge.diagnostics).toEqual([
      "automation retire --undo · thread-chase-daily is not retired on this install, so there is nothing to undo",
    ]);
  });
});
