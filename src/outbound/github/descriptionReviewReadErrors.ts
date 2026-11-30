/**
 * The description-review domain's two live-read failures: the comments already on a pull request, and the pull
 * request a status reads, could not be read whole. Members of `DescriptionReviewError` and built through
 * `DescriptionReviewErrors` (`./descriptionReviewErrors.ts`), which spreads these builders in; kept beside it because
 * both are the provider read failing, never the packet or a review.
 */

/** The comments already on the pull request could not be read whole: a provider failure, a malformed node or a truncated page. */
export interface DescriptionReviewCommentsReadFailedError {
  readonly code: "COMMENTS_READ_FAILED";
  readonly message: string;
}

/** The live pull request a status reads could not be read, or its title, body, base or head is not the shape expected. */
export interface DescriptionReviewPullRequestReadFailedError {
  readonly code: "PULL_REQUEST_READ_FAILED";
  readonly message: string;
}

/** Builders for the two live-read failures, spread into `DescriptionReviewErrors`. */
export const DescriptionReviewReadErrors = {
  commentsReadFailed: ({ detail }: { detail: string }): DescriptionReviewCommentsReadFailedError => ({
    code: "COMMENTS_READ_FAILED",
    message: `the pull request's existing comments could not be read whole, so no review can say the description answers to them: ${detail}`,
  }),
  pullRequestReadFailed: ({ detail }: { detail: string }): DescriptionReviewPullRequestReadFailedError => ({
    code: "PULL_REQUEST_READ_FAILED",
    message: `the pull request could not be read for its description review status: ${detail}`,
  }),
} as const;
