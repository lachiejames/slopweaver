/*
 * Recognising a posted round: the comments a CLEAN review read as the write's own still stand once exactly one GitHub
 * review submitted since reproduces them byte for byte, and every other shape asks for a fresh review. Synthetic values
 * only.
 */
import { describe, expect, it } from "vitest";

import { decideOutgoingCommentCarry } from "../../../../outbound/github/descriptionReviewPostedRound.js";
import {
  inline,
  manifestOf,
  NO_OUTGOING,
  OPEN,
  postedWalkthrough,
  REMARK,
  WALKTHROUGH,
  WALKTHROUGH_SHA256,
} from "./commentCarryFixtures.js";

const NOT_REPRODUCED =
  "the review read inline comments this write was to post, and no GitHub review submitted since reproduces them byte for byte";

describe("decideOutgoingCommentCarry", () => {
  it("changes nothing when the write posts the comments the review read", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: [OPEN],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: WALKTHROUGH_SHA256,
    });
    expect(decision).toEqual({ kind: "carry", mode: "unchanged", remainingComments: [OPEN] });
  });

  it("sets aside the one round that reproduces the reviewed comments, whatever order GitHub returns them in", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: [REMARK, ...postedWalkthrough().toReversed()],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [REMARK],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({
      kind: "carry",
      mode: "posted-round",
      postedReviewId: "PRR_9",
      remainingComments: [REMARK],
    });
  });

  it("recognises a posted round whose threads were resolved since", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: postedWalkthrough({ threadResolved: true }),
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "carry", mode: "posted-round", postedReviewId: "PRR_9", remainingComments: [] });
  });

  it("leaves a comment from another review in place for the history-only decision", () => {
    const other = inline({ id: "RC_X", pullRequestReviewId: "PRR_2", threadResolved: true });
    const decision = decideOutgoingCommentCarry({
      currentComments: [...postedWalkthrough(), other],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({
      kind: "carry",
      mode: "posted-round",
      postedReviewId: "PRR_9",
      remainingComments: [other],
    });
  });

  it("asks for a review when the write posts a different round", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: [],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: manifestOf({ comments: [WALKTHROUGH[0]!], existingComments: [] }).commentsSha256,
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: ["this write posts inline comments other than the ones the review read"],
    });
  });

  it.each([
    ["a body", { body: "💡 why the guard moved, reworded" }],
    ["a path", { path: "src/c.ts" }],
    ["an original line", { originalLine: 10 }],
  ])("asks for a review when the posted round differs in %s", (_label, over) => {
    const [first, second] = postedWalkthrough();
    const changed = inline({
      body: first!.body,
      id: first!.id,
      originalLine: 9,
      path: "src/b.ts",
      pullRequestReviewId: "PRR_9",
      ...over,
    });
    const decision = decideOutgoingCommentCarry({
      currentComments: [changed, second!],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "review", reasons: [NOT_REPRODUCED] });
  });

  it("asks for a review when the posted round is missing one reviewed comment", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: postedWalkthrough().slice(1),
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "review", reasons: [NOT_REPRODUCED] });
  });

  it("asks for a review when the same GitHub review carries one comment more", () => {
    const extra = inline({ id: "RC_E", pullRequestReviewId: "PRR_9" });
    const decision = decideOutgoingCommentCarry({
      currentComments: [...postedWalkthrough(), extra],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "review", reasons: [NOT_REPRODUCED] });
  });

  it("asks for a review, naming each comment, when GitHub names no review for the posted comments", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: postedWalkthrough({ pullRequestReviewId: null }),
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: [
        NOT_REPRODUCED,
        "review-comment RC_P0 names no GitHub review, so no posted round can be recognised by it",
        "review-comment RC_P1 names no GitHub review, so no posted round can be recognised by it",
      ],
    });
  });

  it("asks for a review when a posted comment was copied before the read named its review", () => {
    const [first, second] = WALKTHROUGH;
    const legacy = [
      inline({ body: first!.body, id: "RC_P0", originalLine: first!.line, path: first!.path }),
      inline({ body: second!.body, id: "RC_P1", originalLine: second!.line, path: second!.path }),
    ];
    const decision = decideOutgoingCommentCarry({
      currentComments: legacy,
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: [
        NOT_REPRODUCED,
        "review-comment RC_P0 names no GitHub review, so no posted round can be recognised by it",
        "review-comment RC_P1 names no GitHub review, so no posted round can be recognised by it",
      ],
    });
  });

  it("asks for a review when a comment in the round has no original line", () => {
    const [first, second] = postedWalkthrough();
    const fileLevel = inline({ body: first!.body, id: first!.id, originalLine: null, pullRequestReviewId: "PRR_9" });
    const decision = decideOutgoingCommentCarry({
      currentComments: [fileLevel, second!],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: [
        NOT_REPRODUCED,
        "review-comment RC_P0 has no original line, so it cannot be one of the reviewed inline comments",
      ],
    });
  });

  it("asks for a review when two GitHub reviews each reproduce the round", () => {
    const again = postedWalkthrough({ pullRequestReviewId: "PRR_8" }).map((comment) => ({
      ...comment,
      id: `${comment.id}_again`,
    }));
    const decision = decideOutgoingCommentCarry({
      currentComments: [...postedWalkthrough(), ...again],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({
      kind: "review",
      reasons: [
        "GitHub reviews PRR_8, PRR_9 each reproduce the inline comments the review read, so which one it read is ambiguous",
      ],
    });
  });

  it("asks for a review when the posted round names one comment id twice, before setting any round aside", () => {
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
    const decision = decideOutgoingCommentCarry({
      currentComments: [duplicated, duplicated],
      reviewedCommentsSha256: manifestOf({ comments: twice, existingComments: [] }).commentsSha256,
      reviewedExistingComments: [],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "review", reasons: ["the pull request's comments name comment id RC_DUP twice"] });
  });

  const OLD_IN_PRR_9 = inline({
    body: "old",
    id: "RC_OLD",
    originalLine: 1,
    path: "src/old.ts",
    pullRequestReviewId: "PRR_9",
  });
  const NEW_IN_PRR_9 = inline({
    body: "new",
    id: "RC_NEW",
    originalLine: 2,
    path: "src/new.ts",
    pullRequestReviewId: "PRR_9",
  });
  const NEW_ONLY_SHA256 = manifestOf({
    comments: [{ body: "new", line: 2, path: "src/new.ts" }],
    existingComments: [],
  }).commentsSha256;

  it("never splices a new comment out of a GitHub review that already held one the review read", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: [OLD_IN_PRR_9, NEW_IN_PRR_9],
      reviewedCommentsSha256: NEW_ONLY_SHA256,
      reviewedExistingComments: [OLD_IN_PRR_9],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "review", reasons: [NOT_REPRODUCED] });
  });

  it("never takes a GitHub review a comment the review read named as new, even once that comment is gone", () => {
    const decision = decideOutgoingCommentCarry({
      currentComments: [NEW_IN_PRR_9],
      reviewedCommentsSha256: NEW_ONLY_SHA256,
      reviewedExistingComments: [OLD_IN_PRR_9],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "review", reasons: [NOT_REPRODUCED] });
  });

  it("never counts a comment the review already read as part of a posted round", () => {
    const [first, second] = postedWalkthrough();
    const decision = decideOutgoingCommentCarry({
      currentComments: [first!, second!],
      reviewedCommentsSha256: WALKTHROUGH_SHA256,
      reviewedExistingComments: [first!],
      wantCommentsSha256: NO_OUTGOING,
    });
    expect(decision).toEqual({ kind: "review", reasons: [NOT_REPRODUCED] });
  });
});
