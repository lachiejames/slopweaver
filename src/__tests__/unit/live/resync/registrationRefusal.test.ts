import { describe, expect, it } from "vitest";

import type { RecipeDefinition } from "../../../../live/automation/definition.js";
import type { RegistrationChange } from "../../../../live/resync/registrationPlan.js";
import { type LockedReads, writeRefusal } from "../../../../live/resync/registrationRefusal.js";

/** What an earlier build wrote, before rows stated a workspace. */
const EARLIER: RecipeDefinition = {
  cadence: "0 3 * * *",
  destination: { kind: "local-atlas" },
  effect: "read-write",
  enabled: true,
  kind: "verb-run",
  onMissed: "skip",
  params: { argv: ["automation", "resync", "acme"] },
  recipeId: "resync-atlas-acme",
  schemaVersion: 1,
};

/** The update that brings that row forward to its workspace, carrying the row it adopts. */
const ADOPTING: RegistrationChange = {
  action: "update",
  adopts: EARLIER,
  definition: { ...EARLIER, workspace: "self" },
  reason: null,
  recipeId: EARLIER.recipeId,
};

/** Records read under the lock that name nothing as owned or retired. */
const NOTHING_RECORDED: LockedReads = { ownedNow: new Set(), plannedRetired: new Set(), retiredNow: new Set() };

describe("writeRefusal", () => {
  it("lets an adopting update through while the row still reads exactly as the plan read it", () => {
    const occupant = { definition: EARLIER, kind: "row", recipeId: EARLIER.recipeId, revision: 1 } as const;
    expect(writeRefusal({ change: ADOPTING, locked: NOTHING_RECORDED, occupant })).toBe(null);
  });

  it("refuses an adopting update when the row was edited since the plan read it", () => {
    const occupant = {
      definition: { ...EARLIER, cadence: "0 4 * * *" },
      kind: "row",
      recipeId: EARLIER.recipeId,
      revision: 2,
    } as const;
    expect(writeRefusal({ change: ADOPTING, locked: NOTHING_RECORDED, occupant })).toBe(
      "changed since the plan read it as an earlier build's own write, so it was left as it is",
    );
  });

  it("refuses an unowned update that adopts nothing", () => {
    const { adopts: _adopts, ...plain } = ADOPTING;
    const occupant = { definition: EARLIER, kind: "row", recipeId: EARLIER.recipeId, revision: 1 } as const;
    expect(writeRefusal({ change: plain, locked: NOTHING_RECORDED, occupant })).toBe(
      "no longer recorded as this registrar's since this pass was planned, so it was left as it is",
    );
  });

  it("refuses a create over a row the plan did not see", () => {
    const create: RegistrationChange = { ...ADOPTING, action: "create" };
    const occupant = { kind: "unreadable", revision: 1 } as const;
    expect(writeRefusal({ change: create, locked: NOTHING_RECORDED, occupant })).toBe(
      "the plan saw no row here and one stands at this key, so it is not this registrar's to create over",
    );
  });
});
