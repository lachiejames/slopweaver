/**
 * The firing-posting store port (`live/automation/postingPort.ts`) over the in-memory keyed register: the retired
 * `live/recipe/postings/` directory imported once, an outage that refuses without reading it, a replace that loses
 * returned once and never retried, and a create that loses.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import type { FiringPosting } from "../../../../live/automation/postingLedger.js";
import { readFiringPosting, recordFiringPosting } from "../../../../live/automation/postingLedger.js";
import { firingPostingPortOver } from "../../../../live/automation/postingPort.js";
import { slotAttemptKey } from "../../../../live/automation/slotKey.js";
import { recipeStoreErrors } from "../../../../live/automation/storeErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { memoryPostingRegister } from "../../../recipeStore/postingFake.js";

const POSTING: FiringPosting = {
  channel: "D0FIXTURE",
  postedAtIso: "2026-09-16T12:02:00.000Z",
  recipeId: "growth-ops",
  slotIso: "2026-09-16T12:00:00.000Z",
  ts: "1789560120.000100",
};
const KEY = slotAttemptKey({ recipeId: POSTING.recipeId, slotIso: POSTING.slotIso });
const ERRORS = recipeStoreErrors({ register: "postings" });

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "posting-port-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Write a retired posting file under the home. */
function writeRetired({ posting }: { posting: FiringPosting }): void {
  const dir = stateHomePaths({ home }).live.recipe.postingsDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${KEY}.json`), JSON.stringify(posting), "utf8");
}

describe("firingPostingPortOver", () => {
  it("imports the retired posting once, and a later change to the file is never read", async () => {
    writeRetired({ posting: POSTING });
    const postings = firingPostingPortOver({ register: memoryPostingRegister() });
    const first = unwrap(
      await readFiringPosting({ home, postings, recipeId: POSTING.recipeId, slotIso: POSTING.slotIso }),
    );
    expect(first).toEqual(POSTING);
    writeRetired({ posting: { ...POSTING, ts: "1789560999.000100" } });
    const second = unwrap(
      await readFiringPosting({ home, postings, recipeId: POSTING.recipeId, slotIso: POSTING.slotIso }),
    );
    expect(second).toEqual(POSTING);
  });

  it("answers undefined for a firing that recorded no posting", async () => {
    const postings = firingPostingPortOver({ register: memoryPostingRegister() });
    expect(unwrap(await postings.read({ home, recipeId: "other", slotIso: POSTING.slotIso }))).toBe(undefined);
  });

  it("refuses an outage as POSTING_STORE_UNAVAILABLE and never reads the retired directory", async () => {
    writeRetired({ posting: { ...POSTING, channel: "C0OTHER" } });
    const register = memoryPostingRegister();
    const postings = firingPostingPortOver({ register });
    register.failNext({ code: "storeUnavailable" });
    const read = unwrapErr(await postings.read({ home, recipeId: POSTING.recipeId, slotIso: POSTING.slotIso }));
    expect(read).toEqual(ERRORS.storeUnavailable({ doing: "be opened", reason: KEYED_FAKE_OUTAGE_REASON }));
    expect(register.store.marker).toBe(undefined);
  });

  it("returns a lost replace once as POSTING_REVISION_CONFLICT, with one write attempted", async () => {
    const register = memoryPostingRegister();
    const postings = firingPostingPortOver({ register });
    unwrap(await recordFiringPosting({ home, posting: POSTING, postings }));
    const writesBefore = register.store.writes;
    register.failNext({ code: "revisionConflict" });
    const lost = unwrapErr(await postings.record({ home, posting: { ...POSTING, ts: "1789560999.000100" } }));
    expect(lost).toEqual(ERRORS.revisionConflict({ expectedRevision: 1, key: KEY }));
    expect(register.store.writes).toBe(writesBefore + 1);
  });

  it("replaces an existing posting, the second confirmed ts standing", async () => {
    const postings = firingPostingPortOver({ register: memoryPostingRegister() });
    unwrap(await postings.record({ home, posting: POSTING }));
    unwrap(await postings.record({ home, posting: { ...POSTING, ts: "1789560999.000100" } }));
    const read = unwrap(await postings.read({ home, recipeId: POSTING.recipeId, slotIso: POSTING.slotIso }));
    expect(read!.ts).toBe("1789560999.000100");
  });

  it("refuses a create that lost to another writer as POSTING_ALREADY_EXISTS", async () => {
    const register = memoryPostingRegister();
    unwrap(await register.insertIfAbsent({ document: POSTING, home, key: KEY }));
    const lost = unwrapErr(await register.insertIfAbsent({ document: POSTING, home, key: KEY }));
    expect(lost).toEqual(ERRORS.alreadyExists({ key: KEY }));
  });

  it("refuses a stored row filed under another firing's key as POSTING_INVALID", async () => {
    const register = memoryPostingRegister();
    const misfiled = unwrapErr(await register.insertIfAbsent({ document: POSTING, home, key: "f".repeat(64) }));
    expect(misfiled).toEqual(ERRORS.invalid({ detail: "holds another firing's posting", key: "f".repeat(64) }));
  });
});
