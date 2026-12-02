/*
 * The comment carry: a CLEAN description review still covers a write whose comments moved only in threads GitHub
 * reports resolved or the write resolves, or by the round of inline comments the review read being posted byte for
 * byte, with every other manifest field exact. Recognising the posted round alone is
 * `descriptionReviewPostedRound.test.ts`. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import {
  commentCarriedReview,
  decideExistingCommentCarry,
  historyOnlyCarriedNotice,
  isDescriptionCommentCarryCandidate,
} from "../../../../outbound/github/descriptionReviewCommentCarry.js";
import { postedRoundCarriedNotice } from "../../../../outbound/github/descriptionReviewPostedRound.js";
import type { CommentFreeReceipt } from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  conversation,
  inline,
  manifestOf,
  OPEN,
  postedWalkthrough,
  REMARK,
  receiptOf,
  WALKTHROUGH,
} from "./commentCarryFixtures.js";

describe("decideExistingCommentCarry", () => {
  it("carries when a thread the reviewer read open is now resolved", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [inline({ id: "RC_1", threadResolved: true }), REMARK],
      reviewedComments: [OPEN, REMARK],
    });
    expect(decision).toEqual({ kind: "carry" });
  });

  it("carries when this write supersedes a thread the reviewer read open", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [inline({ id: "RC_1", supersededByThisWrite: true })],
      reviewedComments: [OPEN],
    });
    expect(decision).toEqual({ kind: "carry" });
  });

  it("carries an edited body in a thread that is now resolved", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [inline({ body: "a corrected point", id: "RC_1", threadResolved: true })],
      reviewedComments: [OPEN],
    });
    expect(decision).toEqual({ kind: "carry" });
  });

  it("carries a new review comment posted in a resolved thread", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [OPEN, inline({ id: "RC_2", threadResolved: true })],
      reviewedComments: [OPEN],
    });
    expect(decision).toEqual({ kind: "carry" });
  });

  it("asks for a review when a conversation comment is added", () => {
    const decision = decideExistingCommentCarry({ currentComments: [OPEN, REMARK], reviewedComments: [OPEN] });
    expect(decision).toEqual({ kind: "review", reasons: ["live issue-comment IC_1 was added since the review"] });
  });

  it("asks for a review when a conversation comment is edited", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [conversation({ body: "a new question", id: "IC_1" })],
      reviewedComments: [REMARK],
    });
    expect(decision).toEqual({ kind: "review", reasons: ["live issue-comment IC_1 was edited since the review"] });
  });

  it("asks for a review when an open review comment is added", () => {
    const decision = decideExistingCommentCarry({ currentComments: [OPEN], reviewedComments: [] });
    expect(decision).toEqual({ kind: "review", reasons: ["live review-comment RC_1 was added since the review"] });
  });

  it("asks for a review when an open review comment is edited", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [inline({ body: "a sharper point", id: "RC_1" })],
      reviewedComments: [OPEN],
    });
    expect(decision).toEqual({ kind: "review", reasons: ["live review-comment RC_1 was edited since the review"] });
  });

  it("asks for a review when a comment the reviewer read as history is open now", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [OPEN],
      reviewedComments: [inline({ id: "RC_1", threadResolved: true })],
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: ["review-comment RC_1 was history to the review and is live now"],
    });
  });

  it("asks for a review when a comment the reviewer read is gone, history or not", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [],
      reviewedComments: [inline({ id: "RC_1", threadResolved: true }), REMARK],
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: [
        "review-comment RC_1, which the review read, is gone from the pull request",
        "issue-comment IC_1, which the review read, is gone from the pull request",
      ],
    });
  });

  it("asks for a review when either side names one comment twice", () => {
    const decision = decideExistingCommentCarry({ currentComments: [REMARK, REMARK], reviewedComments: [OPEN, OPEN] });
    expect(decision).toEqual({
      kind: "review",
      reasons: [
        "the reviewed comments name comment id RC_1 twice",
        "the pull request's comments name comment id IC_1 twice",
        "live issue-comment IC_1 was added since the review",
        "review-comment RC_1, which the review read, is gone from the pull request",
      ],
    });
  });

  it("asks for a review when a comment id the reviewer read comes back as another kind", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [conversation({ id: "RC_1" })],
      reviewedComments: [OPEN],
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: ["review-comment RC_1, which the review read, is issue-comment RC_1 now"],
    });
  });

  it("asks for a review when a resolved review comment reuses a live issue comment's id", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [REMARK, inline({ id: "IC_1", threadResolved: true })],
      reviewedComments: [REMARK],
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: [
        "the pull request's comments name comment id IC_1 twice",
        "issue-comment IC_1, which the review read, is review-comment IC_1 now",
      ],
    });
  });

  it("asks for a review when a comment the reviewer read open comes back as another kind in a resolved thread", () => {
    const decision = decideExistingCommentCarry({
      currentComments: [inline({ id: "IC_1", threadResolved: true })],
      reviewedComments: [REMARK],
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: ["issue-comment IC_1, which the review read, is review-comment IC_1 now"],
    });
  });
});

describe("isDescriptionCommentCarryCandidate", () => {
  it("holds when only the existing comments differ", () => {
    const same = isDescriptionCommentCarryCandidate({
      reviewed: manifestOf({ existingComments: [OPEN] }),
      want: manifestOf({ existingComments: [inline({ id: "RC_1", threadResolved: true }), REMARK] }),
    });
    expect(same).toBe(true);
  });

  it("holds when the review read a round and the write posts none", () => {
    const same = isDescriptionCommentCarryCandidate({
      reviewed: manifestOf({ comments: WALKTHROUGH, existingComments: [] }),
      want: manifestOf({ existingComments: postedWalkthrough() }),
    });
    expect(same).toBe(true);
  });

  it("fails when the write posts a round other than the one the review read", () => {
    const same = isDescriptionCommentCarryCandidate({
      reviewed: manifestOf({ comments: WALKTHROUGH, existingComments: [] }),
      want: manifestOf({ comments: [WALKTHROUGH[0]!], existingComments: [] }),
    });
    expect(same).toBe(false);
  });

  it("fails when the change set moved too", () => {
    const same = isDescriptionCommentCarryCandidate({
      reviewed: manifestOf({ existingComments: [OPEN] }),
      want: manifestOf({ changeDigest: "d".repeat(64), existingComments: [OPEN, REMARK] }),
    });
    expect(same).toBe(false);
  });
});

describe("commentCarriedReview", () => {
  const resolvedNow = [inline({ body: "a corrected point", id: "RC_1", threadResolved: true })];

  it("carries the newest CLEAN schema-5 receipt over a history-only change, naming it", () => {
    const receipt = receiptOf({ reviewed: [OPEN] });
    const carried = commentCarriedReview({
      currentComments: resolvedNow,
      receipts: [receipt],
      want: manifestOf({ existingComments: resolvedNow }),
    });
    expect(carried).toEqual({ kind: "carried", notice: historyOnlyCarriedNotice({ receiptId: "R_1" }), receipt });
  });

  it("carries a CLEAN receipt once the round it reviewed is posted byte for byte, naming the posting review", () => {
    const receipt = receiptOf({ outgoing: WALKTHROUGH, reviewed: [REMARK] });
    const current = [REMARK, ...postedWalkthrough()];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receipt],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({
      kind: "carried",
      notice: postedRoundCarriedNotice({ postedReviewId: "PRR_9", receiptId: "R_1" }),
      receipt,
    });
    expect(postedRoundCarriedNotice({ postedReviewId: "PRR_9", receiptId: "R_1" })).toBe(
      "description review: the description and change set are unchanged, so CLEAN receipt R_1 still covers them; the " +
        "inline comments it reviewed were posted byte for byte as GitHub review PRR_9, and the other comments moved " +
        "only in threads GitHub reports resolved or this write resolves.",
    );
  });

  it("carries a posted round alongside a thread the reviewer read open that is resolved now", () => {
    const receipt = receiptOf({ outgoing: WALKTHROUGH, reviewed: [OPEN] });
    const current = [inline({ id: "RC_1", threadResolved: true }), ...postedWalkthrough()];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receipt],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({
      kind: "carried",
      notice: postedRoundCarriedNotice({ postedReviewId: "PRR_9", receiptId: "R_1" }),
      receipt,
    });
  });

  it("still asks for a review when a live comment was added beside the posted round", () => {
    const current = [REMARK, ...postedWalkthrough()];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ outgoing: WALKTHROUGH, reviewed: [] })],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({ kind: "none", reasons: ["live issue-comment IC_1 was added since the review"] });
  });

  // Deliberate, and the one place review-status (which judges a write posting none) and a write disagree: a write
  // posting the reviewed round AGAIN once it is on GitHub would leave a second copy, which no review read.
  it("asks for a review when the write posts the reviewed round again after it is already on GitHub", () => {
    const current = [REMARK, ...postedWalkthrough()];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ outgoing: WALKTHROUGH, reviewed: [REMARK] })],
      want: manifestOf({ comments: WALKTHROUGH, existingComments: current }),
    });
    expect(carried).toEqual({
      kind: "none",
      reasons: [
        "live review-comment RC_P0 was added since the review",
        "live review-comment RC_P1 was added since the review",
      ],
    });
  });

  it("still asks for a review when a comment the reviewer read was edited beside the posted round", () => {
    const current = [inline({ body: "a sharper point", id: "RC_1" }), ...postedWalkthrough()];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ outgoing: WALKTHROUGH, reviewed: [OPEN] })],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({ kind: "none", reasons: ["live review-comment RC_1 was edited since the review"] });
  });

  it("never carries a posted round that names one comment id twice, though its bytes reproduce the review", () => {
    const twice = [
      { body: "x", line: 3, path: "src/a.ts" },
      { body: "x", line: 3, path: "src/a.ts" },
    ];
    const duplicated = inline({
      body: "x",
      id: "RC_DUP",
      originalLine: 3,
      path: "src/a.ts",
      pullRequestReviewId: "PRR_9",
    });
    const current = [duplicated, duplicated];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ outgoing: twice, reviewed: [] })],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({ kind: "none", reasons: ["the pull request's comments name comment id RC_DUP twice"] });
  });

  it("never carries a new comment spliced out of a GitHub review that already held one the review read", () => {
    const old = inline({
      body: "old",
      id: "RC_OLD",
      originalLine: 1,
      path: "src/old.ts",
      pullRequestReviewId: "PRR_9",
    });
    const added = inline({
      body: "new",
      id: "RC_NEW",
      originalLine: 2,
      path: "src/new.ts",
      pullRequestReviewId: "PRR_9",
    });
    const current = [old, added];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ outgoing: [{ body: "new", line: 2, path: "src/new.ts" }], reviewed: [old] })],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({
      kind: "none",
      reasons: [
        "the review read inline comments this write was to post, and no GitHub review submitted since reproduces them byte for byte",
      ],
    });
  });

  it("passes the outgoing decision's reasons through when the posted round does not reproduce the review", () => {
    const current = postedWalkthrough().slice(1);
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ outgoing: WALKTHROUGH, reviewed: [] })],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({
      kind: "none",
      reasons: [
        "the review read inline comments this write was to post, and no GitHub review submitted since reproduces them byte for byte",
      ],
    });
  });

  it("never carries toward a write posting a different round: no receipt is a candidate", () => {
    const carried = commentCarriedReview({
      currentComments: [],
      receipts: [receiptOf({ outgoing: WALKTHROUGH, reviewed: [] })],
      want: manifestOf({ comments: [WALKTHROUGH[1]!], existingComments: [] }),
    });
    expect(carried).toEqual({ kind: "none", reasons: [] });
  });

  it("never combines with a moved change set: no receipt is a candidate", () => {
    const carried = commentCarriedReview({
      currentComments: resolvedNow,
      receipts: [receiptOf({ reviewed: [OPEN] })],
      want: manifestOf({ changeDigest: "d".repeat(64), existingComments: resolvedNow }),
    });
    expect(carried).toEqual({ kind: "none", reasons: [] });
  });

  it("refuses behind a newer BROKEN receipt rather than reaching for an older CLEAN", () => {
    const carried = commentCarriedReview({
      currentComments: resolvedNow,
      receipts: [
        receiptOf({ reviewed: [OPEN] }),
        receiptOf({ receiptId: "R_2", recordedAtIso: "2026-11-19T00:00:00Z", reviewed: [OPEN], verdict: "BROKEN" }),
      ],
      want: manifestOf({ existingComments: resolvedNow }),
    });
    expect(carried).toEqual({
      kind: "none",
      reasons: ["the newest review of this same description, R_2, is BROKEN"],
    });
  });

  it("asks a schema-4 receipt for a fresh review, since it holds no comments to compare", () => {
    const { reviewedExistingComments: _dropped, ...rest } = receiptOf({ reviewed: [OPEN] });
    const older: CommentFreeReceipt = { ...rest, schemaVersion: 4 };
    const carried = commentCarriedReview({
      currentComments: resolvedNow,
      receipts: [older],
      want: manifestOf({ existingComments: resolvedNow }),
    });
    expect(carried).toEqual({
      kind: "none",
      reasons: [
        "receipt R_1 is schema 4 and holds no copy of the comments its reviewer read, so a change to them needs a fresh review",
      ],
    });
  });

  it("passes the decision's reasons through when a live comment changed", () => {
    const current = [OPEN, REMARK];
    const carried = commentCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ reviewed: [OPEN] })],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({ kind: "none", reasons: ["live issue-comment IC_1 was added since the review"] });
  });
});
