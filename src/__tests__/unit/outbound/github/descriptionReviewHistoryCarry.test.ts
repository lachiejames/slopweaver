/*
 * The history-only carry: a CLEAN description review still covers a write whose existing comments moved only in
 * threads GitHub reports resolved or the write resolves, with every other manifest field exact. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { buildDescriptionManifest } from "../../../../outbound/github/descriptionReview.js";
import {
  decideExistingCommentCarry,
  historyCarriedNotice,
  historyCarriedReview,
  sameDescriptionInputsExceptExistingComments,
} from "../../../../outbound/github/descriptionReviewHistoryCarry.js";
import type {
  CommentFreeReceipt,
  DescriptionReviewManifest,
  ExistingPullRequestComment,
  SelfContainedReceipt,
} from "../../../../outbound/github/descriptionReviewTypes.js";

/** One inline comment in thread `threadId`, open, not superseded and unedited unless overridden. */
function inline({
  id,
  threadId = `T_${id}`,
  body = `comment ${id}`,
  threadResolved = false,
  supersededByThisWrite = false,
}: {
  id: string;
  threadId?: string;
  body?: string;
  threadResolved?: boolean;
  supersededByThisWrite?: boolean;
}): ExistingPullRequestComment {
  return {
    authorLogin: "quillfeather",
    body,
    createdAtIso: "2026-11-17T00:00:00Z",
    id,
    kind: "review-comment",
    originalLine: 3,
    path: "src/a.ts",
    supersededByThisWrite,
    threadId,
    threadResolved,
    updatedAtIso: "2026-11-17T00:00:00Z",
    url: `https://github.com/acme/widgets/pull/7#discussion_${id}`,
  };
}

/** A conversation comment, which has no thread and is never history. */
function conversation({ id, body = `remark ${id}` }: { id: string; body?: string }): ExistingPullRequestComment {
  return {
    authorLogin: "quillfeather",
    body,
    createdAtIso: "2026-11-17T00:00:00Z",
    id,
    kind: "issue-comment",
    updatedAtIso: "2026-11-17T00:00:00Z",
    url: `https://github.com/acme/widgets/pull/7#issuecomment-${id}`,
  };
}

/** A manifest over `existingComments`, every other field fixed unless `changeDigest` is overridden. */
function manifestOf({
  existingComments,
  changeDigest = "c".repeat(64),
}: {
  existingComments: readonly ExistingPullRequestComment[];
  changeDigest?: string;
}): DescriptionReviewManifest {
  return buildDescriptionManifest({
    baseBranch: "main",
    body: "A body.",
    changeDigest,
    comments: [],
    existingComments,
    images: [],
    repository: "acme/widgets",
    rulesSha256: "r".repeat(64),
    title: "fix: a title",
  });
}

/** A schema-5 receipt whose reviewer read `reviewed`. */
function receiptOf({
  reviewed,
  verdict = "CLEAN",
  receiptId = "R_1",
  recordedAtIso = "2026-11-18T00:00:00Z",
}: {
  reviewed: readonly ExistingPullRequestComment[];
  verdict?: "CLEAN" | "BROKEN";
  receiptId?: string;
  recordedAtIso?: string;
}): SelfContainedReceipt {
  return {
    historicalReviewThreadIds: [],
    manifest: manifestOf({ existingComments: reviewed }),
    manifestSha256: "m".repeat(64),
    preparationId: "P_1",
    preparedBy: null,
    receiptId,
    recordedAtIso,
    recordedBy: null,
    reviewId: "A_1",
    reviewedExistingComments: reviewed,
    reviewedTreeDelta: [],
    reviewer: "codex",
    schemaVersion: 5,
    summary: "Every unit holds.",
    verdict,
  };
}

const OPEN = inline({ id: "RC_1" });
const REMARK = conversation({ id: "IC_1" });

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

describe("sameDescriptionInputsExceptExistingComments", () => {
  it("holds when only the existing comments differ", () => {
    const same = sameDescriptionInputsExceptExistingComments({
      reviewed: manifestOf({ existingComments: [OPEN] }),
      want: manifestOf({ existingComments: [inline({ id: "RC_1", threadResolved: true }), REMARK] }),
    });
    expect(same).toBe(true);
  });

  it("fails when the change set moved too", () => {
    const same = sameDescriptionInputsExceptExistingComments({
      reviewed: manifestOf({ existingComments: [OPEN] }),
      want: manifestOf({ changeDigest: "d".repeat(64), existingComments: [OPEN, REMARK] }),
    });
    expect(same).toBe(false);
  });
});

describe("historyCarriedReview", () => {
  const resolvedNow = [inline({ body: "a corrected point", id: "RC_1", threadResolved: true })];

  it("carries the newest CLEAN schema-5 receipt over a history-only change, naming it", () => {
    const receipt = receiptOf({ reviewed: [OPEN] });
    const carried = historyCarriedReview({
      currentComments: resolvedNow,
      receipts: [receipt],
      want: manifestOf({ existingComments: resolvedNow }),
    });
    expect(carried).toEqual({ kind: "carried", notice: historyCarriedNotice({ receiptId: "R_1" }), receipt });
  });

  it("never combines with a moved change set: no receipt is a candidate", () => {
    const carried = historyCarriedReview({
      currentComments: resolvedNow,
      receipts: [receiptOf({ reviewed: [OPEN] })],
      want: manifestOf({ changeDigest: "d".repeat(64), existingComments: resolvedNow }),
    });
    expect(carried).toEqual({ kind: "none", reasons: [] });
  });

  it("refuses behind a newer BROKEN receipt rather than reaching for an older CLEAN", () => {
    const carried = historyCarriedReview({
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
    const carried = historyCarriedReview({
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
    const carried = historyCarriedReview({
      currentComments: current,
      receipts: [receiptOf({ reviewed: [OPEN] })],
      want: manifestOf({ existingComments: current }),
    });
    expect(carried).toEqual({ kind: "none", reasons: ["live issue-comment IC_1 was added since the review"] });
  });
});
