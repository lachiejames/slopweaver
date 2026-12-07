/**
 * Which context draws an automation: the workspace its definition states, and only that, through the one placement
 * rule every console page shares, so each automation is drawn in exactly one context and one stating none is a
 * marked finding in `self`.
 */
import { describe, expect, it } from "vitest";

import { automationPlacement, automationsInContext } from "../../lib/automationWorkspace";
import type { Workspace } from "../../lib/workspacePlacementBasis";

const rows: readonly { readonly recipeId: string; readonly workspace: Workspace | undefined }[] = [
  { recipeId: "resync-corpus-linear", workspace: "self" },
  { recipeId: "acme-weekly-digest", workspace: "team" },
  { recipeId: "hand-written-row", workspace: undefined },
];

describe("automationPlacement", () => {
  it("places a stated workspace on that statement", () => {
    expect(automationPlacement({ workspace: "team" })).toEqual({
      by: [{ source: "stated", value: "team", workspace: "team" }],
      kind: "placed",
      workspace: "team",
    });
  });

  it("leaves an automation stating none unplaced, saying why", () => {
    expect(automationPlacement({ workspace: undefined })).toEqual({
      kind: "unplaced",
      why: "its definition states no workspace",
    });
  });
});

describe("automationsInContext", () => {
  it("draws a team automation in work only, counting the rest as the other context's", () => {
    const placed = automationsInContext({ automations: rows, context: "work" });
    expect(placed.shown.map(({ row }) => row.recipeId)).toEqual(["acme-weekly-digest"]);
    expect(placed.tally).toEqual({ conflict: 0, here: 1, other: 2, unplaced: 0 });
  });

  it("draws a self automation and an unplaced one in slopweaver, the unplaced one counted as a finding", () => {
    const placed = automationsInContext({ automations: rows, context: "slopweaver" });
    expect(placed.shown.map(({ row, placement }) => [row.recipeId, placement.kind])).toEqual([
      ["resync-corpus-linear", "placed"],
      ["hand-written-row", "unplaced"],
    ]);
    expect(placed.tally).toEqual({ conflict: 0, here: 2, other: 1, unplaced: 1 });
  });

  it("draws nothing and counts nothing over no automations", () => {
    const placed = automationsInContext({ automations: [], context: "work" });
    expect([placed.shown, placed.tally]).toEqual([[], { conflict: 0, here: 0, other: 0, unplaced: 0 }]);
  });
});
