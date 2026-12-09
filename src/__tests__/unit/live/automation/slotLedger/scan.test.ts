/**
 * Scanning the ledger by row rather than by clock: the row's open attempt, and the open attempt one holder
 * token carries when two firings of a row are held at once.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import type { RecipeSlotAttemptPort } from "../../../../../live/automation/slotAttemptPort.js";
import { memoryRecipeSlotAttemptPort, memorySlotAttemptRegister } from "../../../../recipeStore/slotAttemptFake.js";

import { beginSlotAttempt } from "../../../../../live/automation/slotLedger.js";
import { findAttemptHeldBy, findOpenSlotAttempt } from "../../../../../live/automation/slotLedgerScan.js";
import { settleSlotAttempt } from "../../../../../live/automation/slotSettlement.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { LEASE, RECIPE, SLOT, takeSlot } from "./harness.js";

let home: string;
let slotAttempts: RecipeSlotAttemptPort;

const take = ({ holderToken, nowIso }: { holderToken: string; nowIso: string }) =>
  takeSlot({ holderToken, home, nowIso, slotAttempts });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slot-ledger-"));
  slotAttempts = memoryRecipeSlotAttemptPort();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("findOpenSlotAttempt", () => {
  it("finds a row's open attempt by ROW, even when the clock has moved to the next firing", async () => {
    // The measured bug this exists for: a run claimed for the 12:00 firing, released at 13:00:05, used to
    // derive the 13:00 firing from the clock and release nothing while reporting success.
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    const found = unwrap(await findOpenSlotAttempt({ slotAttempts, home, recipeId: RECIPE }));
    expect(found!.slotIso).toBe(SLOT);
    expect(found!.holderToken).toBe("tok-1");
  });

  it("answers null for a row whose only attempt is settled", async () => {
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    unwrap(
      await settleSlotAttempt({
        slotAttempts,
        holderToken: "tok-1",
        home,
        nowIso: "2026-09-16T12:02:00.000Z",
        outcome: { exitCode: 0, kind: "succeeded", settledAtIso: "2026-09-16T12:02:00.000Z" },
        recipeId: RECIPE,
        slotIso: SLOT,
      }),
    );
    expect(unwrap(await findOpenSlotAttempt({ slotAttempts, home, recipeId: RECIPE }))).toBe(null);
  });

  it("ignores another row's open attempt", async () => {
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    expect(unwrap(await findOpenSlotAttempt({ slotAttempts, home, recipeId: "knock-alerts" }))).toBe(null);
  });

  it("answers null when the ledger has never been written", async () => {
    expect(unwrap(await findOpenSlotAttempt({ slotAttempts, home, recipeId: RECIPE }))).toBe(null);
  });

  it("skips a record it cannot parse rather than failing the whole scan", async () => {
    // A retired file that was never JSON imports as that one row's unreadable record.
    const dir = stateHomePaths({ home }).live.recipe.slotAttemptsDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "zz-corrupt.json"), "{ nope", "utf8");
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    expect(unwrap(await findOpenSlotAttempt({ slotAttempts, home, recipeId: RECIPE }))!.holderToken).toBe("tok-1");
  });

  it("refuses when the store is down, rather than answering that nothing is held", async () => {
    const register = memorySlotAttemptRegister();
    register.failNext({ code: "storeUnavailable" });
    const found = await findOpenSlotAttempt({
      home,
      recipeId: RECIPE,
      slotAttempts: memoryRecipeSlotAttemptPort({ register }),
    });
    expect(unwrapErr(found).code).toBe("SLOT_STORE_UNAVAILABLE");
  });
});

describe("findAttemptHeldBy", () => {
  const NEXT_SLOT = "2026-09-16T16:00:00.000Z";

  it("finds the open attempt one token holds when two seats hold two firings of one row", async () => {
    unwrap(await take({ holderToken: "seat-a", nowIso: "2026-09-16T12:01:00.000Z" }));
    unwrap(
      await beginSlotAttempt({
        slotAttempts,
        holder: "holder-seat-b",
        holderPid: null,
        holderToken: "seat-b",
        home,
        leaseExpiresIso: LEASE,
        nowIso: "2026-09-16T16:01:00.000Z",
        processAlive: () => true,
        recipeId: RECIPE,
        slotIso: NEXT_SLOT,
      }),
    );
    expect(
      unwrap(await findAttemptHeldBy({ slotAttempts, holderToken: "seat-a", home, recipeId: RECIPE }))!.slotIso,
    ).toBe(SLOT);
    expect(
      unwrap(await findAttemptHeldBy({ slotAttempts, holderToken: "seat-b", home, recipeId: RECIPE }))!.slotIso,
    ).toBe(NEXT_SLOT);
  });

  it("answers null for a token no open attempt on the row carries", async () => {
    unwrap(await take({ holderToken: "seat-a", nowIso: "2026-09-16T12:01:00.000Z" }));
    expect(
      unwrap(await findAttemptHeldBy({ slotAttempts, holderToken: "a-stale-token", home, recipeId: RECIPE })),
    ).toBe(null);
  });

  it("answers null once the token's attempt is settled, even though the token still matches", async () => {
    unwrap(await take({ holderToken: "seat-a", nowIso: "2026-09-16T12:01:00.000Z" }));
    unwrap(
      await settleSlotAttempt({
        slotAttempts,
        holderToken: "seat-a",
        home,
        nowIso: "2026-09-16T12:02:00.000Z",
        outcome: { exitCode: 0, kind: "succeeded", settledAtIso: "2026-09-16T12:02:00.000Z" },
        recipeId: RECIPE,
        slotIso: SLOT,
      }),
    );
    expect(unwrap(await findAttemptHeldBy({ slotAttempts, holderToken: "seat-a", home, recipeId: RECIPE }))).toBe(null);
  });
});
