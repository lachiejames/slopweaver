/**
 * The stores the Automations cards share, read once over in-memory registers: an empty home reads as no runs, no
 * firings and every verdict due, and a run stamps register that will not read is a gap, never "never ran".
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { AutomationsReadDeps } from "../../../automations/readLedgers.js";
import { readSharedStores } from "../../../automations/readShared.js";
import { fileHandRegister } from "../../handRegisterFixture.js";
import { memoryRecipeStorePorts } from "../../recipeStorePortsFake.js";
import { inMemorySyncRuns } from "../../syncRunFake.js";

const NOW = "2026-10-03T05:00:00.000Z";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway home, removed after the case. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "automations-shared-"));
  homes.push(home);
  return home;
}

/** The read's edges over in-memory stores, no holder alive. */
function deps(): AutomationsReadDeps {
  return {
    holdsSlot: () => false,
    processAlive: () => false,
    recipe: memoryRecipeStorePorts(),
    register: fileHandRegister(),
    syncRuns: inMemorySyncRuns().port,
  };
}

describe("readSharedStores", () => {
  it("reads an empty home as no runs, no firings and nothing silent, with no gap and no issue", async () => {
    const issues: string[] = [];

    const shared = await readSharedStores({ definitions: [], deps: deps(), home: freshHome(), issues, nowIso: NOW });

    expect(shared.runs).toEqual({});
    expect(shared.verdicts).toEqual([]);
    expect([...shared.attempts.keys()]).toEqual([]);
    expect(shared.runsGap).toBe(null);
    expect(shared.firingsGap).toBe(null);
    expect(issues).toEqual([]);
  });
});
