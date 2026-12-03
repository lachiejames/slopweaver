/**
 * Whether `github pr review-prepare` may build a packet whose outgoing comment set is empty: the walkthrough rule
 * (`skills/github/reference/self-review.md`) decided before a reviewer reads it, so a pass is never spent on a packet
 * the review would only refuse for a missing walkthrough.
 *
 * Pure. The shell reads the change set and the self-review record; this decides. A change set touching only
 * documentation owes no walkthrough, and an open pull request on which the fleet's own round already stands owes no
 * second one for a description-only update. "Stands" is read from the self-review record's owned thread ids matched
 * against the threads GitHub returned, never inferred from comment text or count, and a record that cannot be read
 * refuses rather than allowing.
 */
import type { TreeDeltaEntry } from "./descriptionChangeDigest.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import type { DescriptionReviewComment, ExistingPullRequestComment } from "./descriptionReviewTypes.js";
import { walkthroughPackingFindings } from "./selfReview.js";

/** What the self-review record says about a walkthrough round already on the pull request. */
export type WalkthroughStanding =
  /** The pull request is not opened yet, so no round can stand on it. */
  | { readonly kind: "new" }
  /** The pull request is open: the comments GitHub returned, and the thread ids the record's round owns. */
  | {
      readonly kind: "open";
      readonly existing: readonly ExistingPullRequestComment[];
      readonly ownedThreadIds: readonly string[];
    }
  /** The record could not be read or trusted, so no round can be shown to stand. */
  | { readonly kind: "unreadable"; readonly detail: string };

/**
 * Whether a path is documentation: a git path whose final suffix is lowercase `.md`. A rename is a delete plus an
 * add in the change set (renames are off), so both of its paths are judged.
 *
 * @param path a path as the change set's tree delta names it
 * @returns true for a Markdown file
 */
export function isDocumentationPath({ path }: { path: string }): boolean {
  return path.endsWith(".md");
}

/** Whether one of the record's own threads is among the threads GitHub returned. */
function roundStands({
  existing,
  ownedThreadIds,
}: {
  existing: readonly ExistingPullRequestComment[];
  ownedThreadIds: readonly string[];
}): boolean {
  const owned = new Set(ownedThreadIds);
  return existing.some((comment) => comment.kind === "review-comment" && owned.has(comment.threadId));
}

/**
 * The refusal a prepare owes when the write posts no walkthrough over a change set that needs one, else nothing.
 *
 * @param comments the inline comments the write posts
 * @param entries the change set's tree delta
 * @param standing what the self-review record says about a round already on the pull request
 * @returns `SELF_REVIEW_REQUIRED` naming the paths that need a walkthrough, or undefined when none is owed
 */
export function reviewPrepareSelfReviewError({
  comments,
  entries,
  standing,
}: {
  comments: readonly DescriptionReviewComment[];
  entries: readonly TreeDeltaEntry[];
  standing: WalkthroughStanding;
}): DescriptionReviewError | undefined {
  if (comments.length > 0) {
    return undefined;
  }
  const paths = [...new Set(entries.map((entry) => entry.path))]
    .filter((path) => !isDocumentationPath({ path }))
    .toSorted();
  if (paths.length === 0) {
    return undefined;
  }
  switch (standing.kind) {
    case "new":
      return DescriptionReviewErrors.selfReviewRequired({ paths, why: "the pull request is not opened yet" });
    case "open":
      if (roundStands(standing)) {
        return undefined;
      }
      return DescriptionReviewErrors.selfReviewRequired({
        paths,
        why: "the pull request is open and the self-review record holds no round of its own among its threads",
      });
    case "unreadable":
      return DescriptionReviewErrors.selfReviewRequired({
        paths,
        why: `the self-review record cannot be read, so no round can be shown to stand: ${standing.detail}`,
      });
    default: {
      const unhandled: never = standing;
      return unhandled;
    }
  }
}

/**
 * The refusal a prepare owes when a walkthrough comment breaks the fold's packing rules, else nothing. A packing break
 * a machine decides is named before the live reads and before a reviewer is asked to find it.
 *
 * @param comments the inline comments the write posts
 * @returns `SELF_REVIEW_PACKED` naming each comment and its break, or undefined when none is packed
 */
export function walkthroughPackingRefusal({
  comments,
}: {
  comments: readonly { readonly body: string }[];
}): DescriptionReviewError | undefined {
  const packed = walkthroughPackingFindings({ bodies: comments.map((comment) => comment.body) });
  if (packed.length === 0) {
    return undefined;
  }
  return DescriptionReviewErrors.selfReviewPacked({
    findings: packed.map((finding) => `${finding.path}: ${finding.message}`),
  });
}
