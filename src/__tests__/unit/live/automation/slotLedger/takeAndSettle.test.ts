/**
 * Taking a firing and settling it: who gets the firing, what a settled, failed or deferred attempt does to
 * the next take, and what an untouched firing reads as.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";
import type { RecipeSlotAttempt } from "../../../../../live/automation/slotAttempt.js";
import type { RecipeSlotAttemptError } from "../../../../../live/automation/slotAttemptErrors.js";
import type { RecipeSlotAttemptPort } from "../../../../../live/automation/slotAttemptPort.js";
import { readSlotAttempt, slotAttemptKey } from "../../../../../live/automation/slotLedger.js";
import { settleSlotAttempt } from "../../../../../live/automation/slotSettlement.js";
import type { InMemoryKeyedRegister } from "../../../../keyedRegisterFake.js";
import { memoryRecipeSlotAttemptPort, memorySlotAttemptRegister } from "../../../../recipeStore/slotAttemptFake.js";
import { RECIPE, SLOT, takeSlot } from "./harness.js";

let home: string;
let register: InMemoryKeyedRegister<RecipeSlotAttempt, RecipeSlotAttemptError>;
let slotAttempts: RecipeSlotAttemptPort;

const take = ({ holderToken, nowIso }: { holderToken: string; nowIso: string }) =>
  takeSlot({ holderToken, home, nowIso, slotAttempts });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slot-ledger-"));
  register = memorySlotAttemptRegister();
  slotAttempts = memoryRecipeSlotAttemptPort({ register });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("beginSlotAttempt", () => {
  it("hands the firing to the first caller and refuses the second, which is the double-run fix", async () => {
    const first = await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" });
    const second = await take({ holderToken: "tok-2", nowIso: "2026-09-16T12:01:00.000Z" });
    expect(unwrap(first).kind).toBe("taken");
    expect(unwrap(second).kind).toBe("refused");
    expect(unwrap(second)).toMatchObject({ kind: "refused", verdict: { kind: "held" } });
  });

  it("writes the row under the firing's own key, readable back whole", async () => {
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    const stored = unwrap(await readSlotAttempt({ home, recipeId: RECIPE, slotAttempts, slotIso: SLOT }));
    expect(stored!.holderToken).toBe("tok-1");
    expect(stored!.attempt).toBe(1);
    expect(stored!.slotIso).toBe(SLOT);
    expect(stored!.outcome).toBe(null);
    expect([...register.store.rows.keys()]).toEqual([slotAttemptKey({ recipeId: RECIPE, slotIso: SLOT })]);
  });

  it("refuses a firing that already succeeded, so a re-tick never re-runs it", async () => {
    const first = unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    expect(first.kind).toBe("taken");
    unwrap(
      await settleSlotAttempt({
        holderToken: "tok-1",
        home,
        nowIso: "2026-09-16T12:02:00.000Z",
        outcome: { exitCode: 0, kind: "succeeded", settledAtIso: "2026-09-16T12:02:00.000Z" },
        recipeId: RECIPE,
        slotAttempts,
        slotIso: SLOT,
      }),
    );
    const again = unwrap(await take({ holderToken: "tok-3", nowIso: "2026-09-16T12:03:00.000Z" }));
    expect(again.kind).toBe("refused");
    expect(again).toMatchObject({ kind: "refused", verdict: { kind: "settled" } });
  });

  it("hands a failed firing back once its floor has passed, as the NEXT attempt", async () => {
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    unwrap(
      await settleSlotAttempt({
        holderToken: "tok-1",
        home,
        nowIso: "2026-09-16T12:02:00.000Z",
        outcome: {
          detail: "exit 1",
          exitCode: 1,
          kind: "failed",
          retryNotBeforeIso: "2026-09-16T12:03:00.000Z",
          settledAtIso: "2026-09-16T12:02:00.000Z",
        },
        recipeId: RECIPE,
        slotAttempts,
        slotIso: SLOT,
      }),
    );
    const retried = unwrap(await take({ holderToken: "tok-2", nowIso: "2026-09-16T12:04:00.000Z" }));
    expect(retried.kind).toBe("taken");
    expect(retried).toMatchObject({ attempt: { attempt: 2 }, kind: "taken" });
  });

  it("refuses a firing an ABANDONED attempt holds, leaving the retry judgement to the caller", async () => {
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    const later = unwrap(await take({ holderToken: "tok-2", nowIso: "2026-09-18T00:00:00.000Z" }));
    expect(later.kind).toBe("refused");
    expect(later).toMatchObject({ kind: "refused", verdict: { kind: "abandoned" } });
  });

  it("refuses rather than overwriting a row it cannot read, which would run the firing twice", async () => {
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    const key = slotAttemptKey({ recipeId: RECIPE, slotIso: SLOT });
    register.store.rows.set(key, { ...register.store.rows.get(key)!, document: { not: "a slot row" } });
    const writesBefore = register.store.writes;
    const again = await take({ holderToken: "tok-2", nowIso: "2026-09-18T00:00:00.000Z" });
    expect(unwrapErr(again).code).toBe("SLOT_UNREADABLE");
    expect(register.store.writes).toBe(writesBefore);
  });

  it("refuses a take whose write lost to another writer, once, writing nothing and retrying nothing", async () => {
    register.failNext({ code: "revisionConflict" });
    const lost = await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" });
    expect(unwrapErr(lost).code).toBe("SLOT_REVISION_CONFLICT");
    expect(register.store.writes).toBe(1);
    expect(register.store.rows.size).toBe(0);
  });

  it("refuses a take when the store is down, and takes nothing", async () => {
    register.failNext({ code: "storeUnavailable" });
    const down = await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" });
    expect(unwrapErr(down).code).toBe("SLOT_STORE_UNAVAILABLE");
    expect(register.store.rows.size).toBe(0);
  });
});

describe("settleSlotAttempt", () => {
  it("refuses a token that is not the open attempt's, so a late run cannot close its successor's", async () => {
    unwrap(await take({ holderToken: "tok-1", nowIso: "2026-09-16T12:01:00.000Z" }));
    const settled = await settleSlotAttempt({
      holderToken: "tok-9",
      home,
      nowIso: "2026-09-16T12:02:00.000Z",
      outcome: { exitCode: 0, kind: "succeeded", settledAtIso: "2026-09-16T12:02:00.000Z" },
      recipeId: RECIPE,
      slotAttempts,
      slotIso: SLOT,
    });
    expect(unwrapErr(settled).code).toBe("SLOT_TOKEN_MISMATCH");
    expect(unwrap(await readSlotAttempt({ home, recipeId: RECIPE, slotAttempts, slotIso: SLOT }))!.outcome).toBe(null);
  });
});

describe("readSlotAttempt", () => {
  it("reads a firing nothing has attempted as null, which is every firing's starting state", async () => {
    expect(unwrap(await readSlotAttempt({ home, recipeId: RECIPE, slotAttempts, slotIso: SLOT }))).toBe(null);
  });
});

describe("a DEFERRED firing", () => {
  it("keeps its row, carrying why it deferred, and is takeable again at the same attempt", async () => {
    const taken = unwrap(await take({ holderToken: "tok-1", nowIso: SLOT }));
    expect(taken.kind).toBe("taken");

    const settled = await settleSlotAttempt({
      holderToken: "tok-1",
      home,
      nowIso: "2026-09-16T12:01:00.000Z",
      outcome: {
        detail: "a top-up generation is still opening this batch",
        kind: "deferred",
        settledAtIso: "2026-09-16T12:01:00.000Z",
      },
      recipeId: RECIPE,
      slotAttempts,
      slotIso: SLOT,
    });
    expect(unwrap(settled).outcome!.kind).toBe("deferred");

    const stored = unwrap(await readSlotAttempt({ home, recipeId: RECIPE, slotAttempts, slotIso: SLOT }));
    expect(stored!.outcome).toEqual({
      detail: "a top-up generation is still opening this batch",
      kind: "deferred",
      settledAtIso: "2026-09-16T12:01:00.000Z",
    });

    const retaken = unwrap(await take({ holderToken: "tok-2", nowIso: "2026-09-16T12:02:00.000Z" }));
    expect(retaken.kind).toBe("taken");
    expect(retaken).toMatchObject({ attempt: { attempt: 1 }, kind: "taken" });
  });

  it("does not spend an attempt however often it defers, so three real failures are still available", async () => {
    for (const nth of [1, 2, 3, 4, 5]) {
      const taken = unwrap(await take({ holderToken: `tok-${String(nth)}`, nowIso: SLOT }));
      expect(taken.kind).toBe("taken");
      expect(taken).toMatchObject({ attempt: { attempt: 1 }, kind: "taken" });
      const settled = await settleSlotAttempt({
        holderToken: `tok-${String(nth)}`,
        home,
        nowIso: SLOT,
        outcome: { detail: "still waiting", kind: "deferred", settledAtIso: SLOT },
        recipeId: RECIPE,
        slotAttempts,
        slotIso: SLOT,
      });
      expect(unwrap(settled).outcome!.kind).toBe("deferred");
    }
  });
});
