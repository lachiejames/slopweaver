/**
 * The per-target resync records over the store (`live/resync/resyncStatePort.ts`), driven over the in-memory register
 * fake with the REAL decoder and the REAL one-time import of `live/recipe/resync-state/`: imported once, a corrupt row
 * refused rather than read as absent, an outage that never reads the retired directory, and a write that loses its
 * compare-and-set refused once and never retried.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import type { ResyncState } from "../../../../live/resync/outcome.js";
import { readAllResyncState } from "../../../../live/resync/outcomeStore.js";
import { resyncStateImport } from "../../../../live/resync/resyncStateHomeImport.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { memoryResyncStatePort, memoryResyncStateRegister } from "../../../recipeStore/resyncStateFake.js";

const RECIPE = "resync-atlas-trelica";

const worked: ResyncState = {
  blocker: null,
  lastAttempt: null,
  lastSuccessAtIso: "2026-09-04T22:58:12.975Z",
  recipeId: RECIPE,
};

const ATTEMPT = {
  afterClock: null,
  beforeClock: null,
  exitCode: 0,
  finishedAtIso: "2026-09-04T22:58:12.975Z",
  outcome: "succeeded",
  problems: [],
  recipeId: RECIPE,
  startedAtIso: "2026-09-04T22:50:00.000Z",
} as const;

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "resync-state-"));
});

afterEach(() => {
  chmodSync(home, 0o700);
  rmSync(home, { force: true, recursive: true });
});

/** Write one retired record file under the home, as a build before the move did. */
function retiredRecord({ recipeId, text }: { recipeId: string; text: string }): string {
  const dir = stateHomePaths({ home }).live.recipe.resyncStateDir;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${recipeId}.json`);
  writeFileSync(path, text, "utf8");
  return path;
}

describe("the resync-state register: read and write", () => {
  it("reads a target never attempted as no record", async () => {
    expect(unwrap(await memoryResyncStatePort().read({ home, recipeId: RECIPE }))).toBe(undefined);
  });

  it("reads back what was written, at revision 1, then at 2 after a compare-and-set", async () => {
    const port = memoryResyncStatePort();
    unwrap(await port.write({ expectedRevision: undefined, home, state: worked }));
    const first = unwrap(await port.read({ home, recipeId: RECIPE }))!;
    expect(first.document).toEqual(worked);
    expect(first.revision).toBe(1);
    const failed = { ...worked, lastAttempt: { ...ATTEMPT, exitCode: 1, outcome: "failed" as const } };
    unwrap(await port.write({ expectedRevision: 1, home, state: failed }));
    expect(unwrap(await port.read({ home, recipeId: RECIPE }))!.revision).toBe(2);
  });

  it("refuses a well-formed record for another target rather than carrying its history onto this one", async () => {
    retiredRecord({ recipeId: RECIPE, text: JSON.stringify({ ...worked, recipeId: "resync-corpus-notion" }) });
    const error = unwrapErr(await memoryResyncStatePort().read({ home, recipeId: RECIPE }));
    expect(error.code).toBe("RESYNC_STATE_CORRUPT");
    expect(error.message).toContain("(it records resync-corpus-notion, not this target)");
    expect(error.message).toContain("delete that row (`keyed_register`, register `recipe-resync-state`)");
  });

  it("refuses a record whose last attempt belongs to another target", async () => {
    const attempt = { ...ATTEMPT, recipeId: "resync-corpus-notion" };
    retiredRecord({ recipeId: RECIPE, text: JSON.stringify({ ...worked, lastAttempt: attempt }) });
    expect(unwrapErr(await memoryResyncStatePort().read({ home, recipeId: RECIPE })).message).toContain(
      "(it records resync-corpus-notion, not this target)",
    );
  });

  it("refuses a record that is JSON but not a resync record", async () => {
    retiredRecord({ recipeId: RECIPE, text: JSON.stringify({ recipeId: RECIPE }) });
    const error = unwrapErr(await memoryResyncStatePort().read({ home, recipeId: RECIPE }));
    expect(error.code).toBe("RESYNC_STATE_CORRUPT");
    expect(error.message).toContain("lastSuccessAtIso: ");
  });
});

describe("the one-time import of live/recipe/resync-state/", () => {
  it("imports every retired record once, and a later change to the file is ignored", async () => {
    const path = retiredRecord({ recipeId: RECIPE, text: JSON.stringify(worked) });
    const port = memoryResyncStatePort();
    expect(unwrap(await port.read({ home, recipeId: RECIPE }))!.document).toEqual(worked);
    writeFileSync(path, JSON.stringify({ ...worked, lastSuccessAtIso: "2026-12-01T00:00:00.000Z" }), "utf8");
    expect(unwrap(await port.read({ home, recipeId: RECIPE }))!.document.lastSuccessAtIso).toBe(
      "2026-09-04T22:58:12.975Z",
    );
  });

  it("imports a record that is not JSON as that one target's corrupt row, beside the good ones", async () => {
    retiredRecord({ recipeId: RECIPE, text: JSON.stringify(worked) });
    retiredRecord({ recipeId: "resync-corpus-notion", text: "not json" });
    const report = await readAllResyncState({ home, resyncState: memoryResyncStatePort() });
    expect([...report.states.keys()]).toEqual([RECIPE]);
    expect(report.corrupt.map((error) => error.code)).toEqual(["RESYNC_STATE_CORRUPT"]);
    expect(report.corrupt[0]!.message).toContain("resync-corpus-notion");
    expect(report.corrupt[0]!.message).toContain("(not JSON:");
  });

  it("reads an absent directory as nothing to import", () => {
    expect(unwrap(resyncStateImport({ home }))).toEqual({ state: "absent" });
  });

  it("refuses an import whose directory cannot be listed, naming it, rather than reading it as empty", async () => {
    retiredRecord({ recipeId: RECIPE, text: JSON.stringify(worked) });
    const dir = stateHomePaths({ home }).live.recipe.resyncStateDir;
    chmodSync(dir, 0o000);
    const report = await readAllResyncState({ home, resyncState: memoryResyncStatePort() });
    chmodSync(dir, 0o700);
    expect(report.states.size).toBe(0);
    expect(report.corrupt.map((error) => error.code)).toEqual(["RESYNC_STATE_IMPORT_UNREADABLE"]);
    expect(report.corrupt[0]!.message).toContain("the retired live/recipe/resync-state could not be imported");
  });
});

describe("a store outage, a lost compare-and-set, a taken key", () => {
  it("answers an outage as the typed refusal and never reads the retired directory", async () => {
    retiredRecord({
      recipeId: "resync-corpus-notion",
      text: JSON.stringify({ ...worked, recipeId: "resync-corpus-notion" }),
    });
    const register = memoryResyncStateRegister();
    register.failNext({ code: "storeUnavailable" });
    const error = unwrapErr(await memoryResyncStatePort({ register }).read({ home, recipeId: RECIPE }));
    expect(error.code).toBe("RESYNC_STATE_STORE_UNAVAILABLE");
    expect(register.store.marker).toBe(undefined);
    expect(register.store.rows.size).toBe(0);
  });

  it("folds an outage into the report as one whole-register problem, never an empty map read as nothing recorded", async () => {
    const register = memoryResyncStateRegister();
    register.failNext({ code: "storeUnavailable" });
    const report = await readAllResyncState({ home, resyncState: memoryResyncStatePort({ register }) });
    expect(report.states.size).toBe(0);
    expect(report.corrupt.map((error) => error.code)).toEqual(["RESYNC_STATE_STORE_UNAVAILABLE"]);
  });

  it("refuses a write whose row moved since it was read, once, without retrying", async () => {
    const register = memoryResyncStateRegister();
    const port = memoryResyncStatePort({ register });
    unwrap(await port.write({ expectedRevision: undefined, home, state: worked }));
    const before = register.store.writes;
    register.failNext({ code: "revisionConflict" });
    const error = unwrapErr(await port.write({ expectedRevision: 1, home, state: worked }));
    expect(error.code).toBe("RESYNC_STATE_REVISION_CONFLICT");
    expect(error.message).toContain("expected revision 1");
    expect(register.store.writes).toBe(before + 1);
  });

  it("refuses a first write when another writer recorded the target first", async () => {
    const register = memoryResyncStateRegister();
    const port = memoryResyncStatePort({ register });
    unwrap(await port.write({ expectedRevision: undefined, home, state: worked }));
    const error = unwrapErr(await port.write({ expectedRevision: undefined, home, state: worked }));
    expect(error.code).toBe("RESYNC_STATE_REVISION_CONFLICT");
    expect(error.message).toContain("expected revision 0");
  });
});
