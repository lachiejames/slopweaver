/*
 * `slopweaver automation repair` — the one way a stop becomes taken. It refuses a take that could not hold, since
 * a take naming a dead seat or an undefined recipe would read to the owner as fixed while nothing is.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runRecipeExplain } from "../../../../../cli/commands/automation/explain.js";
import { runRecipeRepair } from "../../../../../cli/commands/automation/repair.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { unwrap } from "../../../../../lib/result.js";
import { readFailureExplanations } from "../../../../../live/automation/failureExplanation.js";
import { failureFindingSlug } from "../../../../../live/automation/failureHold.js";
import type { RecipeStorePorts } from "../../../../../live/automation/ports.js";
import { type RepairTake, readRepairTakes } from "../../../../../live/automation/repairTake.js";
import { openSlotAttempt, type RecipeSlotAttempt } from "../../../../../live/automation/slotAttempt.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { memoryRepairTakeLedger, memoryRepairTakePort } from "../../../../recipeStore/repairTakeFake.js";
import { memoryRecipeSlotAttemptPort, memorySlotAttemptRegister } from "../../../../recipeStore/slotAttemptFake.js";
import { memoryRecipeStorePorts } from "../../../../recipeStorePortsFake.js";
import { dailyRow, writeRecipeDefinitions } from "../../../live/automation/recipeHome.js";

const NOW_ISO = "2026-09-27T15:00:00.000Z";

let home = "";
let out: string[] = [];
let diagnostics: string[] = [];
let recipe: RecipeStorePorts = memoryRecipeStorePorts();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "recipe-repair-"));
  out = [];
  diagnostics = [];
  recipe = memoryRecipeStorePorts();
  writeRecipeDefinitions({ home, rows: [dailyRow()] });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Run the verb over the temp home with this tail, and these output edges. */
function run({
  tail,
  writeOut = (line) => out.push(line),
  writeDiagnostic = (line) => diagnostics.push(line),
}: {
  tail: readonly string[];
  writeOut?: (line: string) => void;
  writeDiagnostic?: (line: string) => void;
}): Promise<number> {
  return runRecipeRepair({
    argv: ["node", "slopweaver", "recipe", "repair", ...tail, "--home", home],
    deps: { now: () => NOW_ISO, recipe, writeDiagnostic, writeOut },
  });
}

/** Every take the register holds. */
async function takes(): Promise<readonly RepairTake[]> {
  return unwrap(await readRepairTakes({ home, repairs: recipe.repairs })).takes;
}

/** A doc for `slug` at `ready`, whose run a seat started unless `started` is false. */
function repairRow({ slug, started = true }: { slug: string; started?: boolean }): void {
  const paths = stateHomePaths({ home });
  mkdirSync(paths.handovers, { recursive: true });
  writeFileSync(join(paths.handovers, `${slug}.md`), `---\nslug: ${slug}\nstatus: ready\n---\n# repair\n`);
  if (started) {
    mkdirSync(paths.runs, { recursive: true });
    writeFileSync(
      join(paths.runs, `${slug}.jsonl`),
      `${JSON.stringify({ atIso: NOW_ISO, branch: "b", docHash: "h", kind: "started" })}\n`,
    );
  }
}

const RECIPE = "vulnfix-digest-acme-admin";
const FAILED_SLOT = "2026-09-27T02:00:00.000Z";
const FINDING = failureFindingSlug({ attempt: 1, recipeId: RECIPE, slotIso: FAILED_SLOT });

/** One failed firing of the row, as `run-due` would have settled it, at the slot and attempt a test names. */
function failedAttempt({
  slotIso = FAILED_SLOT,
  attempt = 1,
}: { slotIso?: string; attempt?: number } = {}): RecipeSlotAttempt {
  const opened = openSlotAttempt({
    attempt,
    holder: "recipe run-due",
    holderPid: null,
    holderToken: "token-failed",
    leaseExpiresIso: "2026-09-28T02:00:00.000Z",
    nowIso: NOW_ISO,
    recipeId: RECIPE,
    slotIso,
  });
  return {
    ...opened,
    outcome: {
      detail: "linear read: HTTP 401 Unauthorized",
      exitCode: 1,
      kind: "failed",
      retryNotBeforeIso: "2026-09-27T03:00:00.000Z",
      settledAtIso: "2026-09-27T02:05:00.000Z",
    },
  };
}

/** Record one failed firing in this test's slot ledger. */
async function seedFailure({ slotIso = FAILED_SLOT }: { slotIso?: string } = {}): Promise<void> {
  unwrap(
    await recipe.slotAttempts.compareAndSet({ attempt: failedAttempt({ slotIso }), expectedRevision: null, home }),
  );
}

/** Replace this test's slot ledger with one already holding these stored rows, read as the store holds them. */
function slotLedgerHolding({ rows }: { rows: readonly { readonly key: string; readonly document: unknown }[] }): void {
  recipe = {
    ...recipe,
    slotAttempts: memoryRecipeSlotAttemptPort({ register: memorySlotAttemptRegister({ seed: rows }) }),
  };
}

/** The line a ledger holding `count` undecodable rows prints in place of naming a failure. */
const undecodedLine = ({ count }: { count: number }): string =>
  `automation repair · ${RECIPE} · ${String(count)} slot ledger row(s) did not decode, so the firings they record are ` +
  "missing from every card, so no failure is named here — read it and explain the one that broke";

describe("recipe repair", () => {
  it("records the take and says the owner gets a note, not a card", async () => {
    repairRow({ slug: "fix-the-digest" });

    expect(await run({ tail: ["vulnfix-digest-acme-admin", "--row", "fix-the-digest"] })).toBe(EXIT_OK);
    expect(out).toEqual([
      "automation repair · vulnfix-digest-acme-admin · taken by fix-the-digest — the owner sees a note, not a card, until that row is done",
      "automation repair · vulnfix-digest-acme-admin · no failed firing in the slot ledger is the one fix-the-digest names, so there is none to explain here",
    ]);
    expect(await takes()).toEqual([
      { recipeId: "vulnfix-digest-acme-admin", row: "fix-the-digest", takenIso: NOW_ISO },
    ]);
  });

  it("refuses a take the store will not hold, folding a home carrying a newline onto one line", async () => {
    rmSync(home, { force: true, recursive: true });
    home = mkdtempSync(join(tmpdir(), "r3\nFORGED-"));
    writeRecipeDefinitions({ home, rows: [dailyRow()] });
    repairRow({ slug: "fix-the-digest" });
    const ledger = memoryRepairTakeLedger();
    recipe = { ...recipe, repairs: memoryRepairTakePort({ ledger }) };
    ledger.failNext({ code: "storeUnavailable" });

    expect(await run({ tail: [RECIPE, "--row", "fix-the-digest"] })).toBe(EXIT_ERROR);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.filter((line) => line.includes("\n"))).toEqual([]);
    expect(diagnostics[0]).toContain("for the recipe repairs register");
    expect(ledger.store.lines).toEqual([]);
  });

  it("takes nothing for a recipe id carrying a newline, since no definition with one loads", async () => {
    writeRecipeDefinitions({ home, rows: [dailyRow({ recipeId: "acme\ndigest" })] });
    repairRow({ slug: "fix-the-digest" });

    expect(await run({ tail: ["acme\ndigest", "--row", "fix-the-digest"] })).toBe(EXIT_ERROR);
    expect(out).toEqual([]);
  });

  it("prints the finding's unexplained failure and a command that, its --why placeholder filled in, files the sentence in this home", async () => {
    repairRow({ slug: FINDING });
    await seedFailure();

    expect(await run({ tail: [RECIPE, "--row", FINDING] })).toBe(EXIT_OK);
    const command = `slopweaver automation explain ${RECIPE} --slot ${FAILED_SLOT} --attempt 1 --home ${home}`;
    expect(out).toEqual([
      `automation repair · ${RECIPE} · taken by ${FINDING} — the owner sees a note, not a card, until that row is done`,
      `automation repair · ${RECIPE} · the failure ${FINDING} names, firing ${FAILED_SLOT} attempt 1, has no plain sentence — no session explained it, so this one does, once it has read why:`,
      "  what it recorded: linear read: HTTP 401 Unauthorized",
      `  ${command} --why "<what broke, so what fixes it.>"`,
    ]);
    expect(diagnostics).toEqual([]);

    const why = "The sign-in expired, so reconnecting it in Setup fixes it.";
    const explained = await runRecipeExplain({
      argv: ["node", ...command.split(" "), "--why", why],
      deps: {
        now: () => NOW_ISO,
        recipe,
        writeDiagnostic: (line) => diagnostics.push(line),
        writeOut: () => undefined,
      },
    });
    expect(explained).toBe(EXIT_OK);
    expect(
      unwrap(await readFailureExplanations({ failureExplanations: recipe.failureExplanations, home })).explanations,
    ).toEqual([{ attempt: 1, recipeId: RECIPE, recordedIso: NOW_ISO, slotIso: FAILED_SLOT, why }]);
    out = [];

    expect(await run({ tail: [RECIPE, "--row", FINDING] })).toBe(EXIT_OK);
    expect(out).toEqual([
      `automation repair · ${RECIPE} · taken by ${FINDING} — the owner sees a note, not a card, until that row is done`,
      `automation repair · ${RECIPE} · the failure ${FINDING} names, firing ${FAILED_SLOT} attempt 1, already reads in plain words`,
    ]);
  });

  it("names no failure as unexplained while the explanations register reads only in part", async () => {
    repairRow({ slug: "fix-the-digest" });
    await seedFailure();
    const register = stateHomePaths({ home }).live.recipe.failureExplanationsJsonl;
    mkdirSync(dirname(register), { recursive: true });
    writeFileSync(register, "{torn\n");

    expect(await run({ tail: [RECIPE, "--row", "fix-the-digest"] })).toBe(EXIT_OK);
    expect(out).toEqual([
      `automation repair · ${RECIPE} · taken by fix-the-digest — the owner sees a note, not a card, until that row is done`,
      `automation repair · ${RECIPE} · the failure explanations register has unreadable line(s) 1, so no failure is named here — read it and explain the one that broke`,
    ]);
    expect(await takes()).toHaveLength(1);
  });

  it("names no failure when the slot ledger holds a row that will not decode", async () => {
    repairRow({ slug: FINDING });
    slotLedgerHolding({ rows: [{ document: { schemaVersion: "torn" }, key: "torn" }] });

    expect(await run({ tail: [RECIPE, "--row", FINDING] })).toBe(EXIT_OK);
    expect(out[1]).toBe(undecodedLine({ count: 1 }));
    expect(out).toHaveLength(2);
  });

  it("names no failure when the finding's firing sits under a key its recipe and slot do not derive", async () => {
    repairRow({ slug: FINDING });
    slotLedgerHolding({ rows: [{ document: failedAttempt(), key: `${RECIPE}.elsewhere` }] });

    expect(await run({ tail: [RECIPE, "--row", FINDING] })).toBe(EXIT_OK);
    expect(out[1]).toBe(undecodedLine({ count: 1 }));
  });

  it("names no failure when the finding's firing has a slot the scheduler never writes, so no command reads as help", async () => {
    const forged = failureFindingSlug({ attempt: 1, recipeId: RECIPE, slotIso: "--help" });
    repairRow({ slug: forged });
    await seedFailure({ slotIso: "--help" });

    expect(await run({ tail: [RECIPE, "--row", forged] })).toBe(EXIT_OK);
    expect(out[1]).toBe(undecodedLine({ count: 1 }));
  });

  it("names no failure when the finding's firing has an attempt the scheduler never writes, so no command is refused", async () => {
    const forged = failureFindingSlug({ attempt: 0, recipeId: RECIPE, slotIso: FAILED_SLOT });
    repairRow({ slug: forged });
    unwrap(
      await recipe.slotAttempts.compareAndSet({ attempt: failedAttempt({ attempt: 0 }), expectedRevision: null, home }),
    );

    expect(await run({ tail: [RECIPE, "--row", forged] })).toBe(EXIT_OK);
    expect(out[1]).toBe(undecodedLine({ count: 1 }));
  });

  it("keeps a recorded take at exit 0 when stdout closes after its own line", async () => {
    repairRow({ slug: "fix-the-digest" });
    const written: string[] = [];

    const code = await run({
      tail: [RECIPE, "--row", "fix-the-digest"],
      writeOut: (line) => {
        if (written.length > 0) {
          throw new Error("write EPIPE");
        }
        written.push(line);
      },
    });

    expect(code).toBe(EXIT_OK);
    expect(written).toEqual([
      `automation repair · ${RECIPE} · taken by fix-the-digest — the owner sees a note, not a card, until that row is done`,
    ]);
    expect(diagnostics).toEqual([
      "automation repair · the take is recorded, but stdout failed before everything printed (write EPIPE)",
    ]);
    expect(await takes()).toHaveLength(1);
  });

  it("says on stderr, still at exit 0, when stdout fails while the finding's pickup lines print", async () => {
    repairRow({ slug: FINDING });
    await seedFailure();
    const written: string[] = [];

    const code = await run({
      tail: [RECIPE, "--row", FINDING],
      writeOut: (line) => {
        if (written.length > 1) {
          throw new Error("write ENOSPC");
        }
        written.push(line);
      },
    });

    expect(code).toBe(EXIT_OK);
    expect(written).toHaveLength(2);
    expect(diagnostics).toEqual([
      "automation repair · the take is recorded, but stdout failed before everything printed (write ENOSPC)",
    ]);
    expect(await takes()).toHaveLength(1);
  });

  it("keeps a recorded take at exit 0 when stdout and stderr are both closed", async () => {
    repairRow({ slug: "fix-the-digest" });

    const code = await run({
      tail: [RECIPE, "--row", "fix-the-digest"],
      writeDiagnostic: () => {
        throw new Error("write EPIPE");
      },
      writeOut: () => {
        throw new Error("write EPIPE");
      },
    });

    expect(code).toBe(EXIT_OK);
    expect(await takes()).toHaveLength(1);
  });

  it("keeps a recorded take at exit 0 when stdout is already closed", async () => {
    repairRow({ slug: "fix-the-digest" });

    const code = await run({
      tail: [RECIPE, "--row", "fix-the-digest"],
      writeOut: () => {
        throw new Error("write EPIPE");
      },
    });

    expect(code).toBe(EXIT_OK);
    expect(await takes()).toHaveLength(1);
  });

  it("prints nothing about failures when the take itself is refused", async () => {
    repairRow({ slug: "fix-the-digest", started: false });
    await seedFailure();

    expect(await run({ tail: [RECIPE, "--row", "fix-the-digest"] })).toBe(EXIT_ERROR);
    expect(out).toEqual([]);
  });

  it("refuses a recipe id no definition carries, and writes nothing", async () => {
    repairRow({ slug: "fix-the-digest" });

    expect(await run({ tail: ["no-such-recipe", "--row", "fix-the-digest"] })).toBe(EXIT_ERROR);
    expect(diagnostics).toEqual([
      "automation repair · no-such-recipe was not taken by fix-the-digest: no recipe definition carries that id",
    ]);
    expect(await takes()).toEqual([]);
  });

  it("refuses a row no seat has started, naming the verb that starts it", async () => {
    repairRow({ slug: "fix-the-digest", started: false });

    expect(await run({ tail: ["vulnfix-digest-acme-admin", "--row", "fix-the-digest"] })).toBe(EXIT_ERROR);
    expect(diagnostics).toEqual([
      "automation repair · vulnfix-digest-acme-admin was not taken by fix-the-digest: no seat has started the row — `handover start` it from the seat doing the repair",
    ]);
  });

  it("refuses a missing --row as a usage mistake", async () => {
    expect(await run({ tail: ["vulnfix-digest-acme-admin"] })).toBe(EXIT_USAGE);
    expect(await takes()).toEqual([]);
  });

  it("refuses a missing recipe id as a usage mistake", async () => {
    expect(await run({ tail: ["--row", "fix-the-digest"] })).toBe(EXIT_USAGE);
  });
});
