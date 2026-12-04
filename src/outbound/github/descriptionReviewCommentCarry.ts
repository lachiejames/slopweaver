/**
 * Carrying an earlier CLEAN description review over a change to the pull request's comments alone, in one of two
 * modes, with every other manifest field, the change set included, matching the receipt byte for byte:
 *
 * - **history only**: the write posts the same comments the review read, and the existing comments moved only in
 *   threads GitHub reports resolved, or that this write resolves;
 * - **posted round**: the review read a round of inline comments this write was to post, the push posted it, and a
 *   write now posting nothing finds that exact round among the existing comments (`./descriptionReviewPostedRound.ts`
 *   recognises it, then sets it aside so everything else is judged as history only).
 *
 * Why it exists: both the comments a write posts and the comments already on the pull request are bound into the
 * manifest. Resolving a self-review round's thread after a CLEAN review used to leave the next write with no receipt,
 * and so did the push that posted the round the review had read: the same bytes moved from "this write posts" to
 * "already on the pull request", and `github pr review-status` reported a green pull request as owing a second review
 * of unchanged text. Neither digest can drop comments without letting a live refutation through, so the carry is
 * EXACT instead.
 *
 * The history-only decision compares by comment id alone against the comments a schema-5 receipt copied at record
 * time, which its decoder re-hashed to the manifest's own digest (`./descriptionReviewShapes.ts`). What fails closed,
 * each into a fresh review:
 *
 * - a write posting comments other than the ones the review read, a different round included;
 * - no review submitted since the review reproducing the round it read, or more than one doing so;
 * - an added comment naming no GitHub review, or anchored to no original line, when the review read a round;
 * - a comment id named twice on either side, whatever kind each carries;
 * - a comment the reviewer read whose id now names another kind of comment;
 * - a live comment added, edited, or read as history by the reviewer and live now;
 * - a comment the reviewer read that is gone, because no provider state left proves it resolved;
 * - a receipt older than schema 5, which holds no comments to compare;
 * - any other manifest difference, so this never combines with the Markdown-materiality carry
 *   (`./descriptionReviewCarry.ts`).
 *
 * What it ignores: a comment that GitHub reports in a resolved thread, or that this write supersedes, new or edited.
 * The thread-level check after any carry still refuses a thread the reviewer read as history that is live again
 * (`historyStillHolds` in `./descriptionReviewGate.ts`). Everything here is pure: the gate passes the receipts it read.
 */

import { manifestSha256Of, newestFirst } from "./descriptionReview.js";
import type { CarriedReview } from "./descriptionReviewCarry.js";
import { existingCommentBoundText } from "./descriptionReviewCommentText.js";
import { isHistoryComment } from "./descriptionReviewHistory.js";
import {
  commentLabelOf,
  decideOutgoingCommentCarry,
  NO_OUTGOING_COMMENTS_SHA256,
  postedRoundCarriedNotice,
} from "./descriptionReviewPostedRound.js";
import type {
  DescriptionReviewManifest,
  DescriptionReviewReceipt,
  DescriptionWriteManifest,
  ExistingPullRequestComment,
} from "./descriptionReviewTypes.js";
import { writeManifestOf } from "./descriptionReviewWriteMatch.js";

/**
 * Whether an earlier review is a candidate for a comment carry: the same description in every field but the two
 * comment digests, the reviewed one's cited evidence set aside because the write cannot see it, and a write posting
 * either the comments the review read or none at all.
 *
 * @param want the manifest the write would send
 * @param reviewed a manifest an earlier review covered
 * @returns true when only the comments may differ, and never toward a different outgoing round
 */
export function isDescriptionCommentCarryCandidate({
  want,
  reviewed,
}: {
  want: DescriptionWriteManifest;
  reviewed: DescriptionReviewManifest;
}): boolean {
  // Through the manifest digest with the two fields blanked, so a field added later is compared without being named.
  const sameElsewhere =
    manifestSha256Of({ manifest: { ...want, commentsSha256: "", existingCommentsSha256: "" } }) ===
    manifestSha256Of({
      manifest: { ...writeManifestOf({ manifest: reviewed }), commentsSha256: "", existingCommentsSha256: "" },
    });
  return (
    sameElsewhere &&
    (want.commentsSha256 === reviewed.commentsSha256 || want.commentsSha256 === NO_OUTGOING_COMMENTS_SHA256)
  );
}

/** Whether a CLEAN review still covers the comments as they stand, or the reasons it does not. */
export type ExistingCommentCarryDecision =
  { readonly kind: "carry" } | { readonly kind: "review"; readonly reasons: readonly string[] };

/**
 * The comments by id alone, with every id named more than once. Never by `(kind, id)`: an issue comment and a review
 * comment sharing an id would then read as two comments, and a resolved one could stand in for a live one.
 */
function byId({ comments }: { comments: readonly ExistingPullRequestComment[] }): {
  readonly index: ReadonlyMap<string, ExistingPullRequestComment>;
  readonly duplicates: readonly string[];
} {
  const index = new Map<string, ExistingPullRequestComment>();
  const duplicates: string[] = [];
  for (const comment of comments) {
    if (index.has(comment.id)) {
      duplicates.push(comment.id);
    }
    index.set(comment.id, comment);
  }
  return { duplicates, index };
}

/** Why one comment the reviewer read no longer stands as that comment, or undefined. */
function reviewedCommentReason({
  reviewed,
  current,
}: {
  reviewed: ExistingPullRequestComment;
  current: ExistingPullRequestComment | undefined;
}): string | undefined {
  if (current === undefined) {
    return `${commentLabelOf({ comment: reviewed })}, which the review read, is gone from the pull request`;
  }
  if (current.kind !== reviewed.kind) {
    return `${commentLabelOf({ comment: reviewed })}, which the review read, is ${commentLabelOf({ comment: current })} now`;
  }
  return undefined;
}

/** Why one comment that is live now is not one the reviewer read live with the same bound fields, or undefined. */
function liveCommentReason({
  current,
  reviewed,
}: {
  current: ExistingPullRequestComment;
  reviewed: ExistingPullRequestComment | undefined;
}): string | undefined {
  const label = commentLabelOf({ comment: current });
  if (reviewed === undefined) {
    return `live ${label} was added since the review`;
  }
  if (reviewed.kind !== current.kind) {
    // Named once, by the reviewed side's check, which also catches a kind change into a resolved thread.
    return undefined;
  }
  if (isHistoryComment({ comment: reviewed })) {
    return `${label} was history to the review and is live now`;
  }
  if (existingCommentBoundText({ comment: reviewed }) !== existingCommentBoundText({ comment: current })) {
    return `live ${label} was edited since the review`;
  }
  return undefined;
}

/**
 * Decide whether the comments a reviewer read still describe the conversation, up to history GitHub reports.
 *
 * @param reviewedComments the comments the receipt's reviewer read
 * @param currentComments the comments as the write reads them now, superseded marks applied
 * @returns carry, or every reason a fresh review is needed
 */
export function decideExistingCommentCarry({
  reviewedComments,
  currentComments,
}: {
  reviewedComments: readonly ExistingPullRequestComment[];
  currentComments: readonly ExistingPullRequestComment[];
}): ExistingCommentCarryDecision {
  const reviewed = byId({ comments: reviewedComments });
  const current = byId({ comments: currentComments });
  const reasons: string[] = [
    ...reviewed.duplicates.map((id) => `the reviewed comments name comment id ${id} twice`),
    ...current.duplicates.map((id) => `the pull request's comments name comment id ${id} twice`),
  ];
  for (const [id, comment] of current.index) {
    if (!isHistoryComment({ comment })) {
      const reason = liveCommentReason({ current: comment, reviewed: reviewed.index.get(id) });
      if (reason !== undefined) {
        reasons.push(reason);
      }
    }
  }
  for (const [id, comment] of reviewed.index) {
    const reason = reviewedCommentReason({ current: current.index.get(id), reviewed: comment });
    if (reason !== undefined) {
      reasons.push(reason);
    }
  }
  if (reasons.length > 0) {
    return { kind: "review", reasons };
  }
  return { kind: "carry" };
}

/**
 * The line a write prints when it rides a history-only carry.
 *
 * @returns the notice naming the receipt
 */
export function historyOnlyCarriedNotice({ receiptId }: { receiptId: string }): string {
  return (
    `description review: the description and change set are unchanged, so CLEAN receipt ${receiptId} still covers ` +
    "them; the pull request's comments moved only in threads GitHub reports resolved or this write resolves."
  );
}

/**
 * Find the newest review of this same description over these same inputs, comments aside, and decide whether it
 * carries. A BROKEN newest refuses rather than reaching behind it for an older CLEAN.
 *
 * @param want the manifest the write would send, which no receipt covers exactly
 * @param currentComments the comments as the write reads them now, superseded marks applied
 * @param receipts every readable receipt in the store
 * @returns the carried receipt with the line the write prints, or why the write needs a fresh review
 */
export function commentCarriedReview({
  want,
  currentComments,
  receipts,
}: {
  want: DescriptionWriteManifest;
  currentComments: readonly ExistingPullRequestComment[];
  receipts: readonly DescriptionReviewReceipt[];
}): CarriedReview {
  const newest = newestFirst({
    receipts: receipts.filter((one) => isDescriptionCommentCarryCandidate({ reviewed: one.manifest, want })),
  })[0];
  if (newest === undefined) {
    return { kind: "none", reasons: [] };
  }
  if (newest.verdict !== "CLEAN") {
    return { kind: "none", reasons: [`the newest review of this same description, ${newest.receiptId}, is BROKEN`] };
  }
  if (
    newest.schemaVersion !== 5 &&
    newest.schemaVersion !== 6 &&
    newest.schemaVersion !== 7 &&
    newest.schemaVersion !== 8
  ) {
    return {
      kind: "none",
      reasons: [
        `receipt ${newest.receiptId} is schema ${String(newest.schemaVersion)} and holds no copy of the comments its reviewer read, so a change to them needs a fresh review`,
      ],
    };
  }
  const outgoing = decideOutgoingCommentCarry({
    currentComments,
    reviewedCommentsSha256: newest.manifest.commentsSha256,
    reviewedExistingComments: newest.reviewedExistingComments,
    wantCommentsSha256: want.commentsSha256,
  });
  if (outgoing.kind === "review") {
    return { kind: "none", reasons: outgoing.reasons };
  }
  const decision = decideExistingCommentCarry({
    currentComments: outgoing.remainingComments,
    reviewedComments: newest.reviewedExistingComments,
  });
  if (decision.kind === "review") {
    return { kind: "none", reasons: decision.reasons };
  }
  const { receiptId } = newest;
  if (outgoing.mode === "posted-round") {
    const notice = postedRoundCarriedNotice({ postedReviewId: outgoing.postedReviewId, receiptId });
    return { kind: "carried", notice, receipt: newest };
  }
  return { kind: "carried", notice: historyOnlyCarriedNotice({ receiptId }), receipt: newest };
}
