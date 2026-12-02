/**
 * The existing-comment shape read back off disk: from a packet's `evidence/pull-request-comments.json` when a review
 * is recorded, and from a schema-5 receipt's `reviewedExistingComments` when a write later decides whether that
 * receipt carries over a change to the comments alone (`./descriptionReviewCommentCarry.ts`). Pure.
 *
 * Both reads hold the comments to the manifest's `existingCommentsSha256`, so a receipt can never carry comments its
 * reviewer did not read: the digest text is the same one the manifest was built from
 * (`./descriptionReviewCommentText.ts`).
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import { textSha256 } from "./descriptionReview.js";
import { existingCommentsDigestText } from "./descriptionReviewCommentText.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import type { ExistingPullRequestComment } from "./descriptionReviewTypes.js";

/** The string fields every existing comment carries. */
const SHARED_STRING_FIELDS = ["id", "body", "createdAtIso", "updatedAtIso", "url"] as const;

/** Whether a parsed value is one existing comment, conversation or inline, with every field its kind declares. */
function isExistingComment(value: unknown): value is ExistingPullRequestComment {
  if (!isRecord(value) || !SHARED_STRING_FIELDS.every((key) => typeof value[key] === "string")) {
    return false;
  }
  const author = value["authorLogin"];
  if (author !== null && typeof author !== "string") {
    return false;
  }
  if (value["kind"] === "issue-comment") {
    return true;
  }
  const line = value["originalLine"];
  // Absent on a comment copied before the read selected it; a stored copy never invents one.
  const review = value["pullRequestReviewId"];
  return (
    value["kind"] === "review-comment" &&
    typeof value["path"] === "string" &&
    (line === null || typeof line === "number") &&
    typeof value["threadId"] === "string" &&
    typeof value["threadResolved"] === "boolean" &&
    typeof value["supersededByThisWrite"] === "boolean" &&
    (!("pullRequestReviewId" in value) || review === null || typeof review === "string")
  );
}

/**
 * A parsed list as the existing comments a manifest names: every entry the comment shape, and the list's digest text
 * hashing to `existingCommentsSha256`.
 *
 * @param value the parsed list
 * @param existingCommentsSha256 the manifest's digest the list must reproduce
 * @param source where the list was read from, named in the refusal
 * @returns the comments, or why they are not the ones the manifest names
 */
export function existingCommentsMatching({
  value,
  existingCommentsSha256,
  source,
}: {
  value: unknown;
  existingCommentsSha256: string;
  source: string;
}): Result<readonly ExistingPullRequestComment[], DescriptionReviewError> {
  if (!Array.isArray(value) || !value.every((one: unknown) => isExistingComment(one))) {
    return err(
      DescriptionReviewErrors.preparationFailed({
        detail: `${source}: the existing comments are not a list of conversation and inline comments`,
      }),
    );
  }
  const comments: readonly ExistingPullRequestComment[] = value;
  if (textSha256({ text: existingCommentsDigestText({ comments }) }) !== existingCommentsSha256) {
    return err(
      DescriptionReviewErrors.preparationFailed({
        detail: `${source}: the existing comments do not hash to the manifest's existingCommentsSha256`,
      }),
    );
  }
  return ok(comments);
}
