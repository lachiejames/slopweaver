/**
 * The slot ledger's store port (`live/automation/slotAttemptPort.ts`) over the in-memory keyed register: the retired
 * `live/recipe/slot-attempts/` directory imported once and never read again, an outage that refuses without reading
 * the directory, a compare-and-set that loses returned once and never retried, and a create that loses.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import { openSlotAttempt, type RecipeSlotAttempt } from "../../../../live/automation/slotAttempt.js";
import { RecipeSlotAttemptErrors } from "../../../../live/automation/slotAttemptErrors.js";
import { recipeSlotAttemptPortOver } from "../../../../live/automation/slotAttemptPort.js";
import { slotAttemptKey } from "../../../../live/automation/slotKey.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { memorySlotAttemptRegister } from "../../../recipeStore/slotAttemptFake.js";

const RECIPE = "growth-ops";
const SLOT = "2026-09-16T12:00:00.000Z";
const KEY = slotAttemptKey({ recipeId: RECIPE, slotIso: SLOT });

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slot-port-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** One open attempt at the fixture firing, held under `holderToken`. */
function attemptHeldBy({ holderToken }: { holderToken: string }): RecipeSlotAttempt {
  return openSlotAttempt({
    attempt: 1,
    holder: `holder-${holderToken}`,
    holderPid: null,
    holderToken,
    leaseExpiresIso: "2026-09-17T12:00:00.000Z",
    nowIso: "2026-09-16T12:01:00.000Z",
    recipeId: RECIPE,
    slotIso: SLOT,
  });
}

/** Write a retired slot file under the home, as a build before the move did. */
function writeRetired({ key, contents }: { key: string; contents: string }): void {
  const dir = stateHomePaths({ home }).live.recipe.slotAttemptsDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${key}.json`), contents, "utf8");
}

describe("recipeSlotAttemptPortOver — the one-time import", () => {
  it("imports the retired row once, and a later change to the file is never read", async () => {
    writeRetired({ contents: JSON.stringify(attemptHeldBy({ holderToken: "tok-file" })), key: KEY });
    const port = recipeSlotAttemptPortOver({ register: memorySlotAttemptRegister() });
    const first = unwrap(await port.read({ home, recipeId: RECIPE, slotIso: SLOT }));
    expect(first!.document.holderToken).toBe("tok-file");
    expect(first!.revision).toBe(1);
    writeRetired({ contents: JSON.stringify(attemptHeldBy({ holderToken: "tok-edited" })), key: KEY });
    const second = unwrap(await port.read({ home, recipeId: RECIPE, slotIso: SLOT }));
    expect(second!.document.holderToken).toBe("tok-file");
  });

  it("imports a retired file that is not JSON as that one firing's unreadable row, never as never-attempted", async () => {
    writeRetired({ contents: "{ torn", key: KEY });
    const port = recipeSlotAttemptPortOver({ register: memorySlotAttemptRegister() });
    const read = unwrapErr(await port.read({ home, recipeId: RECIPE, slotIso: SLOT }));
    expect(read.code).toBe("SLOT_UNREADABLE");
    expect(read.message).toBe(
      RecipeSlotAttemptErrors.unreadable({
        reason: `slot row ${KEY} is not a slot row this build writes`,
        recipeId: RECIPE,
        slotIso: SLOT,
      }).message,
    );
  });
});

describe("recipeSlotAttemptPortOver — an outage", () => {
  it("refuses with SLOT_STORE_UNAVAILABLE and never reads the retired directory in its place", async () => {
    writeRetired({ contents: JSON.stringify(attemptHeldBy({ holderToken: "tok-other-file" })), key: KEY });
    const register = memorySlotAttemptRegister();
    const port = recipeSlotAttemptPortOver({ register });
    register.failNext({ code: "storeUnavailable" });
    const read = unwrapErr(await port.read({ home, recipeId: RECIPE, slotIso: SLOT }));
    expect(read).toEqual(
      RecipeSlotAttemptErrors.storeUnavailable({ doing: "be opened", reason: KEYED_FAKE_OUTAGE_REASON }),
    );
    expect(register.store.marker).toBe(undefined);
    expect(register.store.rows.size).toBe(0);
  });
});

describe("recipeSlotAttemptPortOver — writes are one statement, never retried", () => {
  it("returns a lost compare-and-set once as SLOT_REVISION_CONFLICT, with exactly one write attempted", async () => {
    const register = memorySlotAttemptRegister();
    const port = recipeSlotAttemptPortOver({ register });
    const created = unwrap(
      await port.compareAndSet({ attempt: attemptHeldBy({ holderToken: "tok-1" }), expectedRevision: null, home }),
    );
    const writesBefore = register.store.writes;
    register.failNext({ code: "revisionConflict" });
    const lost = unwrapErr(
      await port.compareAndSet({
        attempt: attemptHeldBy({ holderToken: "tok-2" }),
        expectedRevision: created.revision,
        home,
      }),
    );
    expect(lost).toEqual(RecipeSlotAttemptErrors.revisionConflict({ expectedRevision: 1, key: KEY }));
    expect(register.store.writes).toBe(writesBefore + 1);
    expect(unwrap(await port.read({ home, recipeId: RECIPE, slotIso: SLOT }))!.document.holderToken).toBe("tok-1");
  });

  it("refuses a create over a firing another writer already took, as a revision conflict", async () => {
    const port = recipeSlotAttemptPortOver({ register: memorySlotAttemptRegister() });
    unwrap(
      await port.compareAndSet({ attempt: attemptHeldBy({ holderToken: "tok-1" }), expectedRevision: null, home }),
    );
    const lost = unwrapErr(
      await port.compareAndSet({ attempt: attemptHeldBy({ holderToken: "tok-2" }), expectedRevision: null, home }),
    );
    expect(lost).toEqual(RecipeSlotAttemptErrors.revisionConflict({ expectedRevision: 0, key: KEY }));
  });

  it("removes a row only at the revision it names", async () => {
    const port = recipeSlotAttemptPortOver({ register: memorySlotAttemptRegister() });
    unwrap(
      await port.compareAndSet({ attempt: attemptHeldBy({ holderToken: "tok-1" }), expectedRevision: null, home }),
    );
    const stale = unwrapErr(await port.release({ expectedRevision: 2, home, recipeId: RECIPE, slotIso: SLOT }));
    expect(stale.code).toBe("SLOT_REVISION_CONFLICT");
    unwrap(await port.release({ expectedRevision: 1, home, recipeId: RECIPE, slotIso: SLOT }));
    expect(unwrap(await port.read({ home, recipeId: RECIPE, slotIso: SLOT }))).toBe(undefined);
  });
});

describe("recipeSlotAttemptPortOver — scan", () => {
  it("reads every row with each one decoded on its own, a bad row beside a good one", async () => {
    writeRetired({ contents: "{ torn", key: "0".repeat(64) });
    writeRetired({ contents: JSON.stringify(attemptHeldBy({ holderToken: "tok-1" })), key: KEY });
    const port = recipeSlotAttemptPortOver({ register: memorySlotAttemptRegister() });
    const rows = unwrap(await port.scan({ home }));
    expect(rows.map((row) => row.key)).toEqual(["0".repeat(64), KEY].toSorted());
    expect(rows.find((row) => row.key === KEY)!.attempt.isOk()).toBe(true);
    expect(unwrapErr(rows.find((row) => row.key === "0".repeat(64))!.attempt).code).toBe("SLOT_UNREADABLE");
  });
});
