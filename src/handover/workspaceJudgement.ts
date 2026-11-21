/**
 * Whether a run's seat has to state whose work its row is, and the line `handover start` prints when it does.
 *
 * A context tracks what the work is FOR. A row that states no workspace is a marked finding drawn in `self`, and a
 * relay registered before the console stopped placing by the view carries a reason that names only the console the
 * owner was looking at — `the owner said it on the self console, over no card`. Neither says what the work is for,
 * and every such relay landed in `self` because that is the view everything already sat in. The seat that opens the
 * run is the one reading the words, so it is the one that can say; this line tells it to, before anything else.
 *
 * The match on the old reason is EXACT: it is the one line `site/lib/relayWorkspace.ts` used to write, and any other
 * reason is a writer's own judgement this never second-guesses. Pure.
 */

import type { HandoverDoc } from "./doc.js";

/** The reason a relay over no card carried while the console placed it by the view, in both workspaces. */
const VIEW_PLACED_BECAUSE = /^the owner said it on the (?:team|self) console, over no card$/u;

/**
 * The `workspaceBecause` field a parsed doc carries — present only when the line holds something.
 *
 * @param declared the `workspaceBecause:` line as written, when the doc has one
 * @returns an object to spread into the doc
 */
export function workspaceBecauseField({ declared }: { declared: string | undefined }): {
  readonly workspaceBecause?: string;
} {
  if (declared === undefined || declared === "") {
    return {};
  }
  return { workspaceBecause: declared };
}

/**
 * The line telling a seat to state whose work its row is, or none when the row already says so on its own terms.
 *
 * @param doc the doc a run was just opened for: its slug, workspace and reason
 * @returns the NEXT line, or `undefined` when the row states a workspace for a reason other than the view it was said on
 */
export function workspaceJudgementLine({
  doc,
}: {
  doc: Pick<HandoverDoc, "slug" | "workspace" | "workspaceBecause">;
}): string | undefined {
  const viewPlaced = doc.workspaceBecause !== undefined && VIEW_PLACED_BECAUSE.test(doc.workspaceBecause);
  if (doc.workspace !== undefined && !viewPlaced) {
    return undefined;
  }
  return (
    "  NEXT: this row does not say what its work is for — read what it is for, then state it before proceeding: " +
    `\`slopweaver handover set-workspace ${doc.slug} --workspace team|self --because "<why>"\``
  );
}
