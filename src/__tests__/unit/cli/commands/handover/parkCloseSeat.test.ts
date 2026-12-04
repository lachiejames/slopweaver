/**
 * `handover park`'s close: a seat closing ITSELF records its session closed before the close, since it does not
 * outlive it; any other seat records only off a close that went through. Every close first passes the
 * open-pull-request tripwire, which a run journalled parked clears — the order `./parkRun.ts` writes in.
 */
import { afterEach, describe, expect, it } from "vitest";

import { closeSeat } from "../../../../../cli/commands/handover/parkCloseSeat.js";
import { CmuxErrors } from "../../../../../cmux/errors.js";
import { appendRunEvent } from "../../../../../handover/runStore.js";
import { err, unwrapErr } from "../../../../../lib/result.js";
import { cmuxSessionHarnessOver } from "../../../../../sessionHarness/cmuxHarness.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { INSTANT_WAITS } from "../../../sessionHarness/fakeCmux.js";
import { fakeClient } from "../session/closeDoneFakeCmux.js";
import { home, openKeys, removeFixtureDirs, spawnedRow, workspace, writeDoc } from "../session/closeDoneHarness.js";

afterEach(removeFixtureDirs);

/** A client whose workspace resolve fails, so no close can go through, and the seam's harness over it. */
function unresolvable(): Pick<Parameters<typeof closeSeat>[0], "client" | "harness"> {
  const client = {
    ...fakeClient({ workspaces: [] }).client,
    resolveWorkspace: () =>
      Promise.resolve(err(CmuxErrors.malformedReply({ detail: "socket gone", method: "workspace.resolve" }))),
  };
  return { client, harness: cmuxSessionHarnessOver({ client, waits: INSTANT_WAITS }) };
}

/** Journal the run parked, as `./parkRun.ts` does before it calls `closeSeat`. */
function journalParked({ stateHome, slug }: { stateHome: string; slug: string }): void {
  const runsDir = stateHomePaths({ home: stateHome }).runs;
  appendRunEvent({
    event: { atIso: "2026-12-02T00:00:00.000Z", branch: slug, docHash: "h", kind: "started" },
    runsDir,
    slug,
  });
  appendRunEvent({
    event: {
      atIso: "2026-12-02T00:01:00.000Z",
      branch: slug,
      kind: "parked",
      screenTail: "",
      sessionId: "a-session",
      workspaceRef: "workspace:1",
      worktree: "/work/tree-1",
    },
    runsDir,
    slug,
  });
}

describe("closeSeat", () => {
  it("holds a seat whose run is not parked and whose pull requests will not read, closing nothing", async () => {
    const fixture = home();
    writeDoc({ handoverDir: fixture.handoverDir, lines: [], slug: "parked-doc" });
    spawnedRow({ home: fixture.home, slug: "parked-doc", workspaceRef: "workspace:1" });
    const closed = await closeSeat({
      callerWorkspaceId: undefined,
      ...unresolvable(),
      forced: false,
      home: fixture.home,
      seat: workspace(),
    });
    const failure = unwrapErr(closed);
    expect([failure.kind, openKeys({ home: fixture.home })]).toEqual(["held", ["parked-doc"]]);
    expect(failure).toEqual({
      detail:
        "parked-doc: its own pull requests did not read — parked-doc names no checkout (`repo:`) to resolve its " +
        "repository from, and nothing wakes on its checks — the session stays open until it merges or closes, or " +
        "`slopweaver handover park parked-doc` journals a wake for it",
      journalled: true,
      kind: "held",
      verdict: "open-pull-request",
      workspaceRef: "workspace:1",
    });
  });

  it("records its own seat closed before a close that then fails, and says the park was journalled", async () => {
    const fixture = home();
    spawnedRow({ home: fixture.home, slug: "parked-doc", workspaceRef: "workspace:1" });
    journalParked({ slug: "parked-doc", stateHome: fixture.home });
    const seat = workspace();
    const closed = await closeSeat({
      callerWorkspaceId: seat.workspaceId,
      ...unresolvable(),
      forced: false,
      home: fixture.home,
      seat,
    });
    expect(closed.isErr()).toBe(true);
    expect([unwrapErr(closed).kind, openKeys({ home: fixture.home })]).toEqual(["host", []]);
  });

  it("leaves another seat's session open when the close fails", async () => {
    const fixture = home();
    spawnedRow({ home: fixture.home, slug: "parked-doc", workspaceRef: "workspace:1" });
    journalParked({ slug: "parked-doc", stateHome: fixture.home });
    const closed = await closeSeat({
      callerWorkspaceId: undefined,
      ...unresolvable(),
      forced: false,
      home: fixture.home,
      seat: workspace(),
    });
    expect(closed.isErr()).toBe(true);
    expect([unwrapErr(closed).kind, openKeys({ home: fixture.home })]).toEqual(["host", ["parked-doc"]]);
  });
});
