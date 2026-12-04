/**
 * The workspace a pin is aimed at, and the stale flags it clears. cmux's `pinned` flag is display, so a flag elsewhere
 * never refuses a pin — it is only listed for the pin verb to take down once the record is durable.
 */
import { describe, expect, it } from "vitest";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { listedPinTarget, PinRefusals, stalePinnedElsewhere } from "../../../cmux/pin.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

/** One workspace row with just the fields this decision reads. */
function workspace(
  over: Partial<CmuxWorkspaceSummary> & { workspaceId: string; workspaceRef: string },
): CmuxWorkspaceSummary {
  return {
    currentDirectory: "/repo",
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned: false,
    selected: false,
    title: undefined,
    windowId: "window:1",
    ...over,
  };
}

describe("stalePinnedElsewhere", () => {
  it("lists nothing when nothing is pinned", () => {
    const workspaces = [workspace({ workspaceId: "A", workspaceRef: "workspace:1" })];

    expect(stalePinnedElsewhere({ targetWorkspaceId: "A", workspaces })).toEqual([]);
  });

  it("lists nothing when the target itself is the only one pinned", () => {
    const workspaces = [workspace({ pinned: true, workspaceId: "A", workspaceRef: "workspace:1" })];

    expect(stalePinnedElsewhere({ targetWorkspaceId: "A", workspaces })).toEqual([]);
  });

  it("lists a DIFFERENT pinned workspace as stale rather than refusing the pin", () => {
    const workspaces = [
      workspace({ pinned: true, workspaceId: "A", workspaceRef: "workspace:1" }),
      workspace({ pinned: false, workspaceId: "B", workspaceRef: "workspace:2" }),
    ];

    expect(
      stalePinnedElsewhere({ targetWorkspaceId: "B", workspaces }).map((stale) => stale.workspaceRef),
    ).toStrictEqual(["workspace:1"]);
  });

  it("lists every other pinned workspace in listing order, and no unpinned one", () => {
    const workspaces = [
      workspace({ pinned: true, workspaceId: "A", workspaceRef: "workspace:1" }),
      workspace({ pinned: true, workspaceId: "B", workspaceRef: "workspace:2" }),
      workspace({ pinned: false, workspaceId: "C", workspaceRef: "workspace:3" }),
      workspace({ pinned: true, workspaceId: "D", workspaceRef: "workspace:4" }),
    ];

    expect(
      stalePinnedElsewhere({ targetWorkspaceId: "B", workspaces }).map((stale) => stale.workspaceRef),
    ).toStrictEqual(["workspace:1", "workspace:4"]);
  });
});

describe("listedPinTarget", () => {
  it("answers the target's own listing, so the pin is recorded under its ref", () => {
    const workspaces = [
      workspace({ workspaceId: "A", workspaceRef: "workspace:1" }),
      workspace({ workspaceId: "B", workspaceRef: "workspace:2" }),
    ];

    expect(unwrap(listedPinTarget({ targetWorkspaceId: "B", workspaces })).workspaceRef).toBe("workspace:2");
  });

  it("refuses a target cmux does not list, before anything is pinned", () => {
    const workspaces = [workspace({ workspaceId: "A", workspaceRef: "workspace:1" })];

    expect(unwrapErr(listedPinTarget({ targetWorkspaceId: "Z", workspaces }))).toEqual(
      PinRefusals.workspaceNotListed({ workspaceId: "Z" }),
    );
    expect(unwrapErr(listedPinTarget({ targetWorkspaceId: "Z", workspaces })).message).toBe(
      "Z is not among the workspaces cmux lists, so there is nothing live to pin — run slopweaver cmux list and name one it shows",
    );
  });
});
