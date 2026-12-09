/*
 * `fleet-unhealthy`'s ledger read, `readWindowAttempts`: an empty ledger read as empty, a window that skips an attempt
 * started before it, names a row that will not decode and probes each holder pid, and a store that will not answer
 * read as unmeasurable — over an in-memory slot ledger each case builds.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "#lib/result.js";

import { RecipeSlotAttemptErrors } from "../../../../live/automation/slotAttemptErrors.js";
import { readWindowAttempts } from "../../../../monitor/fleetHealthSource.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../keyedRegisterFake.js";
import { memoryRecipeSlotAttemptPort, memorySlotAttemptRegister } from "../../../recipeStore/slotAttemptFake.js";

import { probed } from "../fleetHealthFixtures.js";

describe("readWindowAttempts", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fleet-health-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("reads an empty ledger as empty, never as unmeasurable", async () => {
    const read = await readWindowAttempts({
      home,
      processAlive: () => true,
      sinceMs: 0,
      slotAttempts: memoryRecipeSlotAttemptPort(),
    });
    expect(read).toEqual({ attempts: [], unread: [] });
  });

  it("skips an attempt started before the window, names one that will not decode, and probes each holder pid", async () => {
    const dir = stateHomePaths({ home }).live.recipe.slotAttemptsDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "torn.json"), "{");
    const slotAttempts = memoryRecipeSlotAttemptPort();
    const live = probed({ holderPid: 4242, outcome: null }).attempt;
    unwrap(await slotAttempts.compareAndSet({ attempt: live, expectedRevision: null, home }));
    const old = probed({ startedAtIso: "2026-09-20T00:00:00.000Z" }).attempt;
    unwrap(await slotAttempts.compareAndSet({ attempt: old, expectedRevision: null, home }));
    const read = await readWindowAttempts({
      home,
      processAlive: ({ pid }) => pid !== 4242,
      sinceMs: Date.parse("2026-09-28T00:00:00Z"),
      slotAttempts,
    });
    expect(read).toEqual({ attempts: [{ attempt: live, holderAlive: false }], unread: ["torn"] });
  });

  it("reads a store that will not answer as unmeasurable, never as a healthy fleet", async () => {
    const register = memorySlotAttemptRegister();
    register.failNext({ code: "storeUnavailable" });
    const read = await readWindowAttempts({
      home,
      processAlive: () => true,
      sinceMs: 0,
      slotAttempts: memoryRecipeSlotAttemptPort({ register }),
    });
    const outage = RecipeSlotAttemptErrors.storeUnavailable({ doing: "be opened", reason: KEYED_FAKE_OUTAGE_REASON });
    expect(read).toEqual({ because: `the slot ledger would not read: ${outage.message}` });
  });
});
