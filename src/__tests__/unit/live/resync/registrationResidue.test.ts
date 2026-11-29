/**
 * The rows nothing should write: a target this install retired, a target the build no longer derives, and a file the
 * plan cannot place — each either delisted, because this registrar wrote it, or left as a conflict.
 */
import { describe, expect, it } from "vitest";

import type { RecipeDefinition } from "../../../../live/automation/definition.js";
import { buildResyncPolicies } from "../../../../live/resync/policy.js";
import {
  planResyncRegistration,
  registrationCounts,
  resyncDefinitionFor,
} from "../../../../live/resync/registrationPlan.js";
import { delistingFor, retiredResidue, unreadableConflict } from "../../../../live/resync/registrationResidue.js";

const FOUR_HOURS = 4 * 60 * 60 * 1000;

const [airtable, clerk] = buildResyncPolicies({
  atlases: ["airtable", "clerk"].map((platform) => ({
    platform,
    resyncCommand: `slopweaver atlas ${platform} sync`,
    seated: true,
    windowMs: FOUR_HOURS,
  })),
  corpus: [],
}).policies;
const airtableRow = resyncDefinitionFor({ policy: airtable! });

// The defect, written as it happened: this plan read no retirement, so a target the install wanted read only on demand
// was created on the first pass and could only be disabled afterwards, with a tick between the two free to fire a walk.
describe("a target this install retired", () => {
  const retiredIds: ReadonlySet<string> = new Set(["resync-atlas-airtable"]);

  it("is never created: no change at all, and counted as retired on this install", () => {
    const plan = planResyncRegistration({ existing: [], owned: [], policies: [airtable!, clerk!], retiredIds });
    expect(plan).toEqual({
      changes: [
        {
          action: "create",
          definition: resyncDefinitionFor({ policy: clerk! }),
          reason: null,
          recipeId: clerk!.recipeId,
        },
      ],
      retiredOnInstall: ["resync-atlas-airtable"],
    });
  });

  it("delists a file this registrar owns, left standing after the retirement", () => {
    const plan = planResyncRegistration({
      existing: [airtableRow],
      owned: [airtableRow.recipeId],
      policies: [airtable!],
      retiredIds,
    });
    expect(plan.changes).toEqual([
      { action: "delist", definition: null, reason: "retired on this install", recipeId: "resync-atlas-airtable" },
    ]);
  });

  it("leaves a file it never recorded writing as a conflict, even one identical to what it would write", () => {
    const plan = planResyncRegistration({ existing: [airtableRow], owned: [], policies: [airtable!], retiredIds });
    expect(plan.changes.map((change) => change.action)).toEqual(["conflict"]);
    expect(plan.changes[0]!.reason).toContain("left alone rather than delisted");
  });

  it("leaves a file the parser refused as a conflict, never deleting bytes nobody read", () => {
    const plan = planResyncRegistration({
      existing: [],
      owned: [airtableRow.recipeId],
      policies: [airtable!],
      retiredIds,
      unreadable: ["resync-atlas-airtable.json"],
    });
    expect(plan.changes.map((change) => change.action)).toEqual(["conflict"]);
    expect(plan.changes[0]!.reason).toContain("a file stands at this id that the definition parser refused");
  });
});

describe("a managed row this build no longer derives", () => {
  const gone: RecipeDefinition = {
    ...airtableRow,
    params: { argv: ["recipe", "resync", "--atlas", "gone"] },
    recipeId: "resync-atlas-gone",
  };

  it("is delisted when this registrar recorded writing it", () => {
    const plan = planResyncRegistration({
      existing: [gone],
      owned: [gone.recipeId],
      policies: [],
      retiredIds: new Set(),
    });
    expect(plan.changes).toEqual([
      {
        action: "delist",
        definition: null,
        reason: "names a target this build no longer schedules",
        recipeId: "resync-atlas-gone",
      },
    ]);
  });

  it("is a conflict when no pass here recorded writing it", () => {
    const plan = planResyncRegistration({ existing: [gone], owned: [], policies: [], retiredIds: new Set() });
    expect(plan.changes[0]!.action).toBe("conflict");
    expect(plan.changes[0]!.reason).toContain("somebody else's row wearing the prefix");
  });
});

describe("retiredResidue", () => {
  const base = { aliased: [], owned: ["resync-atlas-airtable"], recipeId: "resync-atlas-airtable", unreadable: [] };

  it("answers nothing when no file stands at a retired id", () => {
    expect(retiredResidue({ ...base, current: undefined })).toEqual([]);
  });

  it("answers the conflict, never a delisting, for an aliased id even when it is owned", () => {
    const residue = retiredResidue({ ...base, aliased: ["resync-atlas-airtable"], current: airtableRow });
    expect(residue).toEqual([unreadableConflict({ aliased: true, recipeId: "resync-atlas-airtable" })]);
  });
});

describe("delistingFor", () => {
  it("delists an owned id, carrying the reason it was given", () => {
    expect(delistingFor({ aliased: [], owned: ["resync-atlas-a"], reason: "why", recipeId: "resync-atlas-a" })).toEqual(
      { action: "delist", definition: null, reason: "why", recipeId: "resync-atlas-a" },
    );
  });
});

describe("registrationCounts", () => {
  it("counts every action, zeroes included", () => {
    expect(registrationCounts({ plan: { changes: [], retiredOnInstall: [] } })).toEqual({
      conflict: 0,
      create: 0,
      delist: 0,
      retiredOnInstall: 0,
      unchanged: 0,
      update: 0,
    });
  });

  it("counts a withheld target apart from a delisted file", () => {
    const counts = registrationCounts({
      plan: {
        changes: [
          { action: "delist", definition: null, reason: "retired on this install", recipeId: "resync-atlas-a" },
        ],
        retiredOnInstall: ["resync-atlas-a", "resync-atlas-b"],
      },
    });
    expect([counts.delist, counts.retiredOnInstall]).toEqual([1, 2]);
  });
});
