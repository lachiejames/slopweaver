/**
 * The description-review domain's input failures: a file the author named that cannot be read, an image whose bytes
 * are not the digest declared for it, and a `--body-file` holding the authoring file rather than the rendered body.
 * Members of `DescriptionReviewError` and built through `DescriptionReviewErrors` (`./descriptionReviewErrors.ts`),
 * which spreads these builders in; kept beside it because each is the author's input refused before any packet exists,
 * never the packet or a review.
 */

/** The leading digits of a digest, enough for a reader to tell two apart. */
const SHORT = 12;

/** A title, body, image or evidence file the author named that could not be read. */
export interface DescriptionReviewInputUnreadableError {
  readonly code: "INPUT_UNREADABLE";
  readonly message: string;
  readonly path: string;
}

/** An image file whose bytes are not the digest its entry declares, so the reviewer would see another picture. */
export interface DescriptionReviewImageMismatchError {
  readonly code: "IMAGE_MISMATCH";
  readonly message: string;
  readonly path: string;
}

/**
 * A `--body-file` holding the markdown+frontmatter authoring file rather than the rendered body a write sends. A
 * review of those bytes can never open the write, whose gate hashes the rendered body, and its frontmatter names the
 * target repository's owner on a line of its own.
 */
export interface DescriptionReviewBodyFileIsAuthoringFileError {
  readonly code: "BODY_FILE_IS_AUTHORING_FILE";
  readonly message: string;
  readonly path: string;
}

/** The three input failures, one arm of `DescriptionReviewError`. */
export type DescriptionReviewInputError =
  | DescriptionReviewInputUnreadableError
  | DescriptionReviewBodyFileIsAuthoringFileError
  | DescriptionReviewImageMismatchError;

/** Builders for the three input failures, spread into `DescriptionReviewErrors`. */
export const DescriptionReviewInputErrors = {
  bodyFileIsAuthoringFile: ({ path }: { path: string }): DescriptionReviewBodyFileIsAuthoringFileError => ({
    code: "BODY_FILE_IS_AUTHORING_FILE",
    message:
      `${path} is a pull-request authoring file, not the body a write sends, so nothing was prepared. ` +
      "Run the write verb (`github stack push` or `github pr update`) first: its refusal writes the exact body " +
      "and prints the `github pr review-prepare` command over it.",
    path,
  }),
  imageMismatch: ({
    path,
    declared,
    actual,
  }: {
    path: string;
    declared: string;
    actual: string;
  }): DescriptionReviewImageMismatchError => ({
    code: "IMAGE_MISMATCH",
    message: `${path} holds bytes ${actual.slice(0, SHORT)}…, not the ${declared.slice(0, SHORT)}… its entry declares`,
    path,
  }),
  inputUnreadable: ({ path, detail }: { path: string; detail: string }): DescriptionReviewInputUnreadableError => ({
    code: "INPUT_UNREADABLE",
    message: `${path} cannot be read: ${detail}`,
    path,
  }),
} as const;
