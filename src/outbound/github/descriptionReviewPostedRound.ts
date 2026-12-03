/**
 * Recognising the round of inline comments a CLEAN description review read as the write's own, once the push has
 * posted it: the outgoing half of the comment carry (`./descriptionReviewCommentCarry.ts`).
 *
 * The receipt holds only the digest of the round it reviewed, so a posted round is recognised, never inferred. The
 * inline comments are grouped by the GitHub review each was submitted in (`pullRequestReviewId`, evidence no digest
 * binds); a review is a round only when it is wholly new, none of its comments read by the review and none the review
 * read naming it, and exactly one such whole group must reproduce that digest over `{path, originalLine, body}`
 * (`descriptionCommentsText`, `./descriptionReviewCommentText.ts`), so a changed path, line, body, count or duplicate
 * misses. That group is set aside, and the comment carry judges everything else as history only.
 *
 * What fails closed, each into a fresh review: a write posting comments other than the ones the review read; any
 * comment id named twice on the pull request, checked before a round is set aside; no review submitted since
 * reproducing the round, or more than one doing so; and, when none does, each added comment
 * naming no GitHub review or anchored to no original line is named. A unit carry asks the same recognition whether a
 * source read the comments standing now (`sameExistingCommentsUpToPostedRound`), holding the rest to exact equality.
 * Everything here is pure.
 */

import { textSha256 } from "./descriptionReview.js";
import { descriptionCommentsText, existingCommentsDigestText } from "./descriptionReviewCommentText.js";
import type {
  DescriptionReviewManifest,
  ExistingPullRequestComment,
  ExistingReviewComment,
} from "./descriptionReviewTypes.js";

/** The digest of a write posting no inline comments. */
export const NO_OUTGOING_COMMENTS_SHA256 = textSha256({ text: descriptionCommentsText({ comments: [] }) });

/**
 * How the comments a review read as this write's own stand now: unchanged, or posted as one recognised round, with the
 * existing comments left for the history-only decision once that round is set aside.
 */
export type OutgoingCommentCarryDecision =
  | {
      readonly kind: "carry";
      readonly mode: "unchanged";
      readonly remainingComments: readonly ExistingPullRequestComment[];
    }
  | {
      readonly kind: "carry";
      readonly mode: "posted-round";
      readonly postedReviewId: string;
      readonly remainingComments: readonly ExistingPullRequestComment[];
    }
  | { readonly kind: "review"; readonly reasons: readonly string[] };

/**
 * One comment's identity, in the words a carry's reason names it by.
 *
 * @returns the comment's kind and id
 */
export function commentLabelOf({ comment }: { comment: ExistingPullRequestComment }): string {
  return `${comment.kind} ${comment.id}`;
}

/** Every comment id named more than once, by id alone whatever the kind, once each in first-repeat order. */
function duplicateIds({ comments }: { comments: readonly ExistingPullRequestComment[] }): readonly string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const comment of comments) {
    if (seen.has(comment.id)) {
      repeated.add(comment.id);
    }
    seen.add(comment.id);
  }
  return [...repeated];
}

/** The inline review comments among some comments. */
function inlineComments({ comments }: { comments: readonly ExistingPullRequestComment[] }): ExistingReviewComment[] {
  return comments.filter((comment): comment is ExistingReviewComment => comment.kind === "review-comment");
}

/**
 * The GitHub reviews submitted since the review, each with its WHOLE set of inline comments as they stand, and the
 * added inline comments naming no review. Every current inline comment is grouped, the ones the review read
 * included, so a review is new only when none of its comments was read and none the review read named it: a
 * review that already held a comment at review time is never a round, however its later comments read.
 */
function newRounds({
  currentComments,
  reviewedExistingComments,
}: {
  currentComments: readonly ExistingPullRequestComment[];
  reviewedExistingComments: readonly ExistingPullRequestComment[];
}): {
  readonly rounds: ReadonlyMap<string, readonly ExistingReviewComment[]>;
  readonly unattributed: readonly ExistingReviewComment[];
} {
  const reviewedIds = new Set(reviewedExistingComments.map((comment) => comment.id));
  const knownReviewIds = new Set(
    inlineComments({ comments: reviewedExistingComments }).flatMap((comment) =>
      typeof comment.pullRequestReviewId === "string" ? [comment.pullRequestReviewId] : [],
    ),
  );
  const current = inlineComments({ comments: currentComments });
  const groups = Map.groupBy(
    current.filter((comment) => typeof comment.pullRequestReviewId === "string"),
    (comment) => String(comment.pullRequestReviewId),
  );
  const unattributed = current.filter(
    (comment) => typeof comment.pullRequestReviewId !== "string" && !reviewedIds.has(comment.id),
  );
  const rounds = new Map<string, readonly ExistingReviewComment[]>();
  for (const [reviewId, group] of groups) {
    if (!knownReviewIds.has(reviewId) && group.every((comment) => !reviewedIds.has(comment.id))) {
      rounds.set(reviewId, group);
    }
  }
  return { rounds, unattributed };
}

/** Whether one whole round, as posted, is exactly the outgoing comments a review's digest names. */
function roundReproduces({
  round,
  reviewedCommentsSha256,
}: {
  round: readonly ExistingReviewComment[];
  reviewedCommentsSha256: string;
}): boolean {
  const posted: { path: string; line: number; body: string }[] = [];
  for (const comment of round) {
    if (comment.originalLine === null) {
      return false;
    }
    posted.push({ body: comment.body, line: comment.originalLine, path: comment.path });
  }
  return textSha256({ text: descriptionCommentsText({ comments: posted }) }) === reviewedCommentsSha256;
}

/** Why no posted round could be recognised: the general reason, then each added comment that could not be grouped. */
function unrecognisedRoundReasons({
  unattributed,
  rounds,
}: {
  unattributed: readonly ExistingReviewComment[];
  rounds: ReadonlyMap<string, readonly ExistingReviewComment[]>;
}): readonly string[] {
  const unanchored = [...rounds.values()].flat().filter((comment) => comment.originalLine === null);
  return [
    "the review read inline comments this write was to post, and no GitHub review submitted since reproduces them byte for byte",
    ...unattributed.map(
      (comment) => `${commentLabelOf({ comment })} names no GitHub review, so no posted round can be recognised by it`,
    ),
    ...unanchored.map(
      (comment) =>
        `${commentLabelOf({ comment })} has no original line, so it cannot be one of the reviewed inline comments`,
    ),
  ];
}

/**
 * Decide how the comments a review read as this write's own stand now. Equal outgoing digests change nothing. A
 * write posting none, over a review that read a round, carries only when exactly one GitHub review submitted since
 * reproduces that round whole; that round is then set aside from the existing comments.
 *
 * @param currentComments the comments as the write reads them now, superseded marks applied
 * @param reviewedExistingComments the comments already on the pull request when the review read it
 * @param reviewedCommentsSha256 the digest of the comments the review read as this write's own
 * @param wantCommentsSha256 the digest of the comments this write posts
 * @returns the carry, with what remains for the history-only decision, or every reason a fresh review is needed
 */
export function decideOutgoingCommentCarry({
  currentComments,
  reviewedExistingComments,
  reviewedCommentsSha256,
  wantCommentsSha256,
}: {
  currentComments: readonly ExistingPullRequestComment[];
  reviewedExistingComments: readonly ExistingPullRequestComment[];
  reviewedCommentsSha256: string;
  wantCommentsSha256: string;
}): OutgoingCommentCarryDecision {
  if (wantCommentsSha256 === reviewedCommentsSha256) {
    return { kind: "carry", mode: "unchanged", remainingComments: currentComments };
  }
  if (wantCommentsSha256 !== NO_OUTGOING_COMMENTS_SHA256) {
    return {
      kind: "review",
      reasons: ["this write posts inline comments other than the ones the review read"],
    };
  }
  // Before any round is set aside, so the history-only decision's own duplicate check is never handed a list a
  // duplicate was filtered out of: a round naming one id twice would otherwise reproduce a digest listing it twice.
  const duplicates = duplicateIds({ comments: currentComments });
  if (duplicates.length > 0) {
    return {
      kind: "review",
      reasons: duplicates.map((id) => `the pull request's comments name comment id ${id} twice`),
    };
  }
  const { rounds, unattributed } = newRounds({ currentComments, reviewedExistingComments });
  const matching = [...rounds.entries()].filter(([, round]) => roundReproduces({ reviewedCommentsSha256, round }));
  if (matching.length > 1) {
    const ids = matching.map(([reviewId]) => reviewId).toSorted();
    return {
      kind: "review",
      reasons: [
        `GitHub reviews ${ids.join(", ")} each reproduce the inline comments the review read, so which one it read is ambiguous`,
      ],
    };
  }
  const [only] = matching;
  if (only === undefined) {
    return { kind: "review", reasons: unrecognisedRoundReasons({ rounds, unattributed }) };
  }
  const [postedReviewId, round] = only;
  const posted = new Set(round.map((comment) => comment.id));
  return {
    kind: "carry",
    mode: "posted-round",
    postedReviewId,
    remainingComments: currentComments.filter(
      (comment) => !(comment.kind === "review-comment" && posted.has(comment.id)),
    ),
  };
}

/**
 * Whether the comments already on the pull request are exactly the ones a review read, up to the round it read as
 * outgoing having been posted: the same existing-comments digest, or that round posted as one recognised review under
 * a write posting none, with every other comment hashing to the reviewed digest. Exact equality, never the history-only
 * leniency, so an edited comment in a resolved thread still differs. A unit carry asks this of its source
 * (`./descriptionReviewUnitCarry.ts`).
 *
 * @param want the manifest the fresh review was bound to
 * @param reviewed the manifest the earlier review was bound to
 * @param currentComments the comments as the fresh review read them, superseded marks applied
 * @param reviewedExistingComments the comments already on the pull request when the earlier review read it
 * @returns true when the existing comments differ by nothing but that posted round
 */
export function sameExistingCommentsUpToPostedRound({
  want,
  reviewed,
  currentComments,
  reviewedExistingComments,
}: {
  want: DescriptionReviewManifest;
  reviewed: DescriptionReviewManifest;
  currentComments: readonly ExistingPullRequestComment[];
  reviewedExistingComments: readonly ExistingPullRequestComment[];
}): boolean {
  if (want.existingCommentsSha256 === reviewed.existingCommentsSha256) {
    return true;
  }
  const outgoing = decideOutgoingCommentCarry({
    currentComments,
    reviewedCommentsSha256: reviewed.commentsSha256,
    reviewedExistingComments,
    wantCommentsSha256: want.commentsSha256,
  });
  if (outgoing.kind !== "carry" || outgoing.mode !== "posted-round") {
    return false;
  }
  const remaining = textSha256({ text: existingCommentsDigestText({ comments: outgoing.remainingComments }) });
  return remaining === reviewed.existingCommentsSha256;
}

/**
 * The line a write prints when the round its review read has been posted.
 *
 * @param receiptId the carried receipt
 * @param postedReviewId the GitHub review that posted the round
 * @returns the notice naming the receipt and the posting review
 */
export function postedRoundCarriedNotice({
  receiptId,
  postedReviewId,
}: {
  receiptId: string;
  postedReviewId: string;
}): string {
  return (
    `description review: the description and change set are unchanged, so CLEAN receipt ${receiptId} still covers ` +
    `them; the inline comments it reviewed were posted byte for byte as GitHub review ${postedReviewId}, and the ` +
    "other comments moved only in threads GitHub reports resolved or this write resolves."
  );
}
