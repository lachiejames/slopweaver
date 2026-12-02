/*
 * Shared synthetic comments, manifests and receipts for the comment carry's tests
 * (`descriptionReviewCommentCarry.test.ts`, `descriptionReviewPostedRound.test.ts`).
 */
import { buildDescriptionManifest } from "../../../../outbound/github/descriptionReview.js";
import type {
  DescriptionReviewComment,
  DescriptionWriteManifest,
  ExistingPullRequestComment,
  SelfContainedReceipt,
} from "../../../../outbound/github/descriptionReviewTypes.js";

/**
 * One inline comment in thread `threadId`, open, not superseded and unedited unless overridden.
 *
 * @param pullRequestReviewId the GitHub review it was submitted in, left off the comment when undefined
 * @returns the comment
 */
export function inline({
  id,
  threadId = `T_${id}`,
  body = `comment ${id}`,
  path = "src/a.ts",
  originalLine = 3,
  threadResolved = false,
  supersededByThisWrite = false,
  pullRequestReviewId,
}: {
  id: string;
  threadId?: string;
  body?: string;
  path?: string;
  originalLine?: number | null;
  threadResolved?: boolean;
  supersededByThisWrite?: boolean;
  pullRequestReviewId?: string | null;
}): ExistingPullRequestComment {
  const comment: ExistingPullRequestComment = {
    authorLogin: "quillfeather",
    body,
    createdAtIso: "2026-11-17T00:00:00Z",
    id,
    kind: "review-comment",
    originalLine,
    path,
    supersededByThisWrite,
    threadId,
    threadResolved,
    updatedAtIso: "2026-11-17T00:00:00Z",
    url: `https://github.com/acme/widgets/pull/7#discussion_${id}`,
  };
  if (pullRequestReviewId === undefined) {
    return comment;
  }
  return { ...comment, pullRequestReviewId };
}

/**
 * A conversation comment, which has no thread and is never history.
 *
 * @returns the comment
 */
export function conversation({ id, body = `remark ${id}` }: { id: string; body?: string }): ExistingPullRequestComment {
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

/**
 * A manifest over `existingComments` and the outgoing `comments`, every other field fixed unless overridden.
 *
 * @returns the write manifest
 */
export function manifestOf({
  existingComments,
  comments = [],
  changeDigest = "c".repeat(64),
}: {
  existingComments: readonly ExistingPullRequestComment[];
  comments?: readonly DescriptionReviewComment[];
  changeDigest?: string;
}): DescriptionWriteManifest {
  return buildDescriptionManifest({
    baseBranch: "main",
    body: "A body.",
    changeDigest,
    comments,
    existingComments,
    images: [],
    repository: "acme/widgets",
    rulesSha256: "r".repeat(64),
    title: "fix: a title",
  });
}

/**
 * A schema-5 receipt whose reviewer read `reviewed` already on the pull request and `outgoing` as the write's own.
 *
 * @returns the receipt
 */
export function receiptOf({
  reviewed,
  outgoing = [],
  verdict = "CLEAN",
  receiptId = "R_1",
  recordedAtIso = "2026-11-18T00:00:00Z",
}: {
  reviewed: readonly ExistingPullRequestComment[];
  outgoing?: readonly DescriptionReviewComment[];
  verdict?: "CLEAN" | "BROKEN";
  receiptId?: string;
  recordedAtIso?: string;
}): SelfContainedReceipt {
  return {
    historicalReviewThreadIds: [],
    manifest: manifestOf({ comments: outgoing, existingComments: reviewed }),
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

/** An open inline comment. */
export const OPEN = inline({ id: "RC_1" });

/** A conversation comment. */
export const REMARK = conversation({ id: "IC_1" });

/** The walkthrough a review read as the write's own: two inline comments, in no particular order. */
export const WALKTHROUGH: readonly DescriptionReviewComment[] = [
  { body: "💡 why the guard moved", line: 9, path: "src/b.ts" },
  { body: "🧪 the case that proves it", line: 3, path: "src/a.ts" },
];

/**
 * The walkthrough as GitHub holds it once posted, in review `PRR_9`, open unless overridden.
 *
 * @returns the posted comments, `RC_P0` and `RC_P1`
 */
export function postedWalkthrough({
  threadResolved = false,
  pullRequestReviewId = "PRR_9",
}: { threadResolved?: boolean; pullRequestReviewId?: string | null } = {}): readonly ExistingPullRequestComment[] {
  return WALKTHROUGH.map((comment, index) =>
    inline({
      body: comment.body,
      id: `RC_P${String(index)}`,
      originalLine: comment.line,
      path: comment.path,
      pullRequestReviewId,
      threadResolved,
    }),
  );
}

/** The outgoing digest of a write posting no inline comments. */
export const NO_OUTGOING = manifestOf({ existingComments: [] }).commentsSha256;

/** The outgoing digest of a write posting the walkthrough. */
export const WALKTHROUGH_SHA256 = manifestOf({ comments: WALKTHROUGH, existingComments: [] }).commentsSha256;
