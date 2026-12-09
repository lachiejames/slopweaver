/**
 * Which review children `session close-done` reads a posture for before it plans, and what a posture the store could
 * not give reads as. Pure; every input is inline.
 */
import { describe, expect, it } from "vitest";

import type { AskLifecycleEvent } from "../../../live/ask/lifecycle.js";
import { heldReviewPosture, reviewChildrenToJudge } from "../../../sessions/reviewChildren.js";
import { childRow, childWorkspace, planChildren } from "./closeDone/children.js";
import { ASK, captured, dispatched, NOW, REVIEW_NAME, WORKER_KEY } from "./dispatchFixtures.js";

/** A dispatch whose lease ran out an hour before {@link NOW}. */
const LAPSED = [captured(), dispatched({ leaseExpiresAt: "2026-09-03T09:00:00.000Z" })];

describe("reviewChildrenToJudge", () => {
  it("names the one reviewer of a running turn whose row pairs to a live workspace", () => {
    const children = reviewChildrenToJudge({ askEvents: LAPSED, rows: [childRow()], workspaces: [childWorkspace()] });
    expect(children.map((child) => [child.role, child.workspaceName, child.lifecycle.messageTs])).toEqual([
      ["review", REVIEW_NAME, ASK.messageTs],
    ]);
  });

  it("names none once the ask reached a terminal, which the planner judges without a posture", () => {
    const answered: AskLifecycleEvent = { ...ASK, answerTs: "1789046999.1", kind: "answered", tsIso: NOW };
    expect(
      reviewChildrenToJudge({ askEvents: [captured(), answered], rows: [childRow()], workspaces: [childWorkspace()] }),
    ).toEqual([]);
  });

  it("names none for the ask worker, whose evidence never reads a review", () => {
    const worker = childRow({ sessionKey: WORKER_KEY });
    expect(reviewChildrenToJudge({ askEvents: LAPSED, rows: [worker], workspaces: [childWorkspace()] })).toEqual([]);
  });

  it("names none for a row with no live workspace to pair to", () => {
    expect(reviewChildrenToJudge({ askEvents: LAPSED, rows: [childRow()], workspaces: [] })).toEqual([]);
  });
});

describe("heldReviewPosture", () => {
  it("is a reviewer mid-verdict spawned at the sweep's instant", () => {
    expect(heldReviewPosture({ nowIso: NOW })).toEqual({
      hasUsableVerdict: false,
      inFlight: true,
      recordOpen: true,
      spawnedAt: NOW,
    });
  });

  // The property it exists for, end to end through the planner: the same lapsed-lease reviewer the planner reaps on
  // "no review" is KEPT when its review could not be read.
  it("keeps a reviewer past its parent's lease that the planner reaps on no review", () => {
    const rows = [childRow()];
    const workspaces = [childWorkspace()];
    expect(planChildren({ askEvents: LAPSED, rows, workspaces }).map((item) => item.kind)).toEqual(["candidate"]);
    expect(planChildren({ askEvents: LAPSED, review: heldReviewPosture({ nowIso: NOW }), rows, workspaces })).toEqual([
      { kind: "kept", reason: "dispatch-open", row: childRow() },
    ]);
  });
});
