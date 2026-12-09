/**
 * The owed-finding register over the store: a debt round-trips, an empty register owes nothing, the retired directory
 * is imported once with a file that is not a debt named rather than skipped, a directory that will not list refuses
 * the import, an outage never reads the directory, a write is one statement refused — not retried — when another
 * writer won, and the board — a row that READS as this slug's, never an exit code or a bare path — says whether a
 * finding landed.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  clearFindingDebt,
  type FindingDebt,
  findingOnBoard,
  readFindingDebts,
  recordFindingDebt,
} from "../../../../live/automation/findingDebt.js";
import { recipeStoreErrors } from "../../../../live/automation/storeErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { memoryFindingDebtPort, memoryFindingDebtRegister } from "../../../recipeStore/findingDebtFake.js";

const DEBT: FindingDebt = {
  argv: ["--ask", "a recipe failed", "--slug", "recipe-failing-vanta-a1", "--home", "/h"],
  finding: "recipe-failing-vanta-a1",
  recipeId: "vanta",
  recordedIso: "2026-10-13T03:00:00.000Z",
};

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "finding-debt-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The retired debt directory under the test home. */
const retiredDir = (): string => stateHomePaths({ home }).live.recipe.findingDebtDir;

/** Put a row file at the finding's path in `dir`, its front matter naming `slug`. */
function writeRow({ dir, slug = DEBT.finding }: { dir: string; slug?: string }): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${DEBT.finding}.md`), `---\nslug: ${slug}\nstatus: ready\n---\n# finding\n`, "utf8");
}

describe("the owed-finding register", () => {
  it("owes nothing when the register is empty and no retired directory exists", async () => {
    expect(unwrap(await readFindingDebts({ findingDebts: memoryFindingDebtPort(), home }))).toEqual({
      debts: [],
      unread: [],
    });
  });

  it("round-trips a debt, replaces it on a second record, and owes nothing once cleared", async () => {
    const register = memoryFindingDebtRegister();
    const findingDebts = memoryFindingDebtPort({ register });
    unwrap(await recordFindingDebt({ debt: DEBT, findingDebts, home }));
    unwrap(await recordFindingDebt({ debt: { ...DEBT, recordedIso: "2026-10-14T03:00:00.000Z" }, findingDebts, home }));
    expect(unwrap(await readFindingDebts({ findingDebts, home }))).toEqual({
      debts: [{ ...DEBT, recordedIso: "2026-10-14T03:00:00.000Z" }],
      unread: [],
    });
    expect(register.store.rows.get(DEBT.finding)!.revision).toBe(2);

    unwrap(await clearFindingDebt({ finding: DEBT.finding, findingDebts, home }));
    unwrap(await clearFindingDebt({ finding: DEBT.finding, findingDebts, home }));
    expect(unwrap(await readFindingDebts({ findingDebts, home }))).toEqual({ debts: [], unread: [] });
  });

  it("imports the retired directory once, naming each file that is not a debt rather than skipping it", async () => {
    mkdirSync(retiredDir(), { recursive: true });
    writeFileSync(join(retiredDir(), `${DEBT.finding}.json`), JSON.stringify(DEBT), "utf8");
    writeFileSync(join(retiredDir(), "broken.json"), "{not json", "utf8");
    writeFileSync(join(retiredDir(), "renamed.json"), JSON.stringify(DEBT), "utf8");
    writeFileSync(join(retiredDir(), "half.json"), JSON.stringify({ ...DEBT, argv: [1] }), "utf8");
    execFileSync("mkfifo", [join(retiredDir(), "blocked.json")]);
    const findingDebts = memoryFindingDebtPort();

    expect(unwrap(await readFindingDebts({ findingDebts, home }))).toEqual({
      debts: [DEBT],
      unread: ["blocked", "broken", "half", "renamed"],
    });

    rmSync(retiredDir(), { force: true, recursive: true });
    expect(unwrap(await readFindingDebts({ findingDebts, home })).debts).toEqual([DEBT]);
  });

  it("replaces and clears a row that was imported unreadable, by its revision", async () => {
    mkdirSync(retiredDir(), { recursive: true });
    writeFileSync(join(retiredDir(), `${DEBT.finding}.json`), "{torn", "utf8");
    const findingDebts = memoryFindingDebtPort();
    expect(unwrap(await readFindingDebts({ findingDebts, home })).unread).toEqual([DEBT.finding]);

    unwrap(await recordFindingDebt({ debt: DEBT, findingDebts, home }));
    expect(unwrap(await readFindingDebts({ findingDebts, home }))).toEqual({ debts: [DEBT], unread: [] });
  });

  it("refuses an import of a retired directory that will not list, so nothing owed reads as nothing", async () => {
    mkdirSync(dirname(retiredDir()), { recursive: true });
    writeFileSync(retiredDir(), "", "utf8");

    const refused = unwrapErr(await readFindingDebts({ findingDebts: memoryFindingDebtPort(), home }));

    expect(refused.code).toBe("FINDING_DEBT_IMPORT_UNREADABLE");
    expect(refused.message).toContain(`the retired ${retiredDir()} could not be imported`);
  });

  it("refuses an import of a retired directory behind a dangling link, though its listing fails as ENOENT", async () => {
    mkdirSync(dirname(retiredDir()), { recursive: true });
    symlinkSync(join(home, "moved-away"), retiredDir());

    const refused = unwrapErr(await readFindingDebts({ findingDebts: memoryFindingDebtPort(), home }));

    expect(refused.code).toBe("FINDING_DEBT_IMPORT_UNREADABLE");
  });

  it("refuses with the outage on a store that is down, never reading the retired directory", async () => {
    mkdirSync(retiredDir(), { recursive: true });
    writeFileSync(join(retiredDir(), `${DEBT.finding}.json`), JSON.stringify(DEBT), "utf8");
    const register = memoryFindingDebtRegister();
    register.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await readFindingDebts({ findingDebts: memoryFindingDebtPort({ register }), home }));

    expect(refused).toEqual(
      recipeStoreErrors({ register: "finding-debts" }).storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
      }),
    );
    expect(register.store.rows.size).toBe(0);
  });

  it("refuses a record another writer beat to the row, once, and writes nothing", async () => {
    const register = memoryFindingDebtRegister();
    const findingDebts = memoryFindingDebtPort({ register });
    unwrap(await recordFindingDebt({ debt: DEBT, findingDebts, home }));
    const writes = register.store.writes;
    register.failNext({ code: "revisionConflict" });

    const refused = unwrapErr(
      await recordFindingDebt({ debt: { ...DEBT, recordedIso: "2026-10-14T03:00:00.000Z" }, findingDebts, home }),
    );

    expect(refused).toEqual(
      recipeStoreErrors({ register: "finding-debts" }).revisionConflict({ expectedRevision: 1, key: DEBT.finding }),
    );
    expect(register.store.writes).toBe(writes + 1);
    expect(unwrap(await readFindingDebts({ findingDebts, home })).debts).toEqual([DEBT]);
  });

  it("refuses a first record another writer created in the gap, naming the key it found taken", async () => {
    const register = memoryFindingDebtRegister();
    register.failNext({ code: "revisionConflict" });

    const refused = unwrapErr(
      await recordFindingDebt({ debt: DEBT, findingDebts: memoryFindingDebtPort({ register }), home }),
    );

    expect(refused).toEqual(recipeStoreErrors({ register: "finding-debts" }).alreadyExists({ key: DEBT.finding }));
  });

  it("refuses a finding that is not a safe slug, naming why", async () => {
    const refused = unwrapErr(
      await recordFindingDebt({ debt: { ...DEBT, finding: "../escape" }, findingDebts: memoryFindingDebtPort(), home }),
    );
    expect(refused.code).toBe("FINDING_DEBT_NOT_WRITTEN");
    expect(refused.message).toContain("not a safe slug");
  });
});

describe("findingOnBoard", () => {
  it("reads a finding as landed only when the board holds its row", () => {
    expect(findingOnBoard({ finding: DEBT.finding, home })).toBe(false);

    writeRow({ dir: stateHomePaths({ home }).handovers });

    expect(findingOnBoard({ finding: DEBT.finding, home })).toBe(true);
  });

  it("reads an ARCHIVED row as on the board, so finished work is never registered again", () => {
    writeRow({ dir: stateHomePaths({ home }).handoverArchive });

    expect(findingOnBoard({ finding: DEBT.finding, home })).toBe(true);
  });

  it("reads a path that holds no readable row by this slug as NOT landed — a directory, or another slug", () => {
    mkdirSync(join(stateHomePaths({ home }).handovers, `${DEBT.finding}.md`), { recursive: true });
    const directory = findingOnBoard({ finding: DEBT.finding, home });
    rmSync(join(stateHomePaths({ home }).handovers, `${DEBT.finding}.md`), { recursive: true });
    writeRow({ dir: stateHomePaths({ home }).handovers, slug: "some-other-row" });
    const otherSlug = findingOnBoard({ finding: DEBT.finding, home });

    expect({ directory, otherSlug }).toEqual({ directory: false, otherSlug: false });
  });

  it("reads a whole doc whose run journal will not decode as NOT landed — the hold reads it the same way", () => {
    writeRow({ dir: stateHomePaths({ home }).handovers });
    mkdirSync(stateHomePaths({ home }).runs, { recursive: true });
    writeFileSync(join(stateHomePaths({ home }).runs, `${DEBT.finding}.jsonl`), "{torn\n", "utf8");

    expect(findingOnBoard({ finding: DEBT.finding, home })).toBe(false);
  });
});
