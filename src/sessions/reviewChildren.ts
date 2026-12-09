/**
 * Which REVIEW children `session close-done`'s planner can ask a review posture of, and what a posture the store
 * could not give reads as. The planner (`./closeDone.ts`) is synchronous and the review records live in the store,
 * so the verb reads each posture here BEFORE it plans, and hands the planner a lookup. Pure.
 */
import type { CmuxWorkspaceSummary } from "../cmux/client.js";
import type { AskLifecycleEvent } from "../live/ask/lifecycle.js";
import type { ReviewPosture } from "../live/turn/leaseJudgement.js";
import { isAppRow, pairRowsToWorkspaces } from "./closeDone.js";
import { type DispatchChild, dispatchChildrenBySessionKey } from "./dispatchChildren.js";
import type { SessionItem } from "./session.js";

/**
 * The children whose posture the planner can ask for: a dispatch row (no slug) naming exactly one child, a reviewer
 * of an ask with no terminal yet, whose row pairs to a live workspace. A child this misses is judged by
 * {@link heldReviewPosture}, the direction that keeps a seat.
 *
 * @param askEvents every parsed ask-lifecycle event
 * @param rows the folded session ledger
 * @param workspaces every live workspace
 * @returns the children to read a review posture for, at most one per row
 */
export function reviewChildrenToJudge({
  askEvents,
  rows,
  workspaces,
}: {
  askEvents: readonly AskLifecycleEvent[];
  rows: readonly SessionItem[];
  workspaces: readonly CmuxWorkspaceSummary[];
}): readonly DispatchChild[] {
  const childrenByKey = dispatchChildrenBySessionKey({ askEvents });
  const dispatchRows = rows.filter(
    (row) =>
      row.slug === undefined &&
      row.workspaceRef !== undefined &&
      !isAppRow({ row }) &&
      childrenByKey.has(row.sessionKey),
  );
  return [...pairRowsToWorkspaces({ rows: dispatchRows, workspaces }).keys()].flatMap((row) => {
    const children = childrenByKey.get(row.sessionKey)!; // every dispatch row was filtered on having children
    const only = children[0]!;
    return children.length === 1 && only.role === "review" && only.terminal === undefined ? [only] : [];
  });
}

/**
 * The posture of a review the store could not give: a reviewer mid-verdict, spawned now, so the sweep keeps its seat
 * inside the review hold — exactly as stranded recovery holds an ask whose posture is unreadable. Never "no review",
 * which would reap a reviewer that may be writing its verdict.
 *
 * @param nowIso the sweep's instant, which the hold is measured from
 * @returns the held posture
 */
export function heldReviewPosture({ nowIso }: { nowIso: string }): ReviewPosture {
  return { hasUsableVerdict: false, inFlight: true, recordOpen: true, spawnedAt: nowIso };
}
