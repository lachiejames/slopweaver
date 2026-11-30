/**
 * The body a description review is prepared over must be the bytes a write sends, never the authoring file it was
 * rendered from.
 *
 * Why it exists: a session passed its markdown+frontmatter authoring file as `review-prepare --body-file`. The
 * reviewer read the frontmatter's `target:` block as part of the description and flagged its owner line on check 3,
 * three passes running. None of those receipts could ever have opened the write, because the write gate hashes the
 * rendered body (`./descriptionReview.ts`), so the passes were spent on bytes no write would send.
 *
 * The criterion is the authoring parser accepting the source WHOLE, never a leading `---`: a body opening on a
 * horizontal rule, or on frontmatter the form grammar or schema declines, is still eligible as body bytes. The one
 * edge this refuses on purpose is a body that is itself a complete valid authoring file, which is indistinguishable
 * from the mistake.
 */
import { err, ok, type Result } from "#lib/result.js";

import { parseAuthoringFile } from "./authoringFile.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";

/**
 * Admit a `--body-file`'s text as the body under review, or refuse it as an authoring file. Pure.
 *
 * @param path the file the text was read from, named in the refusal
 * @param source the file's exact text
 * @returns the text unchanged, or `BODY_FILE_IS_AUTHORING_FILE` when the authoring parser accepts it whole
 */
export function descriptionReviewBodyInput({
  path,
  source,
}: {
  path: string;
  source: string;
}): Result<string, DescriptionReviewError> {
  if (parseAuthoringFile({ source }).isOk()) {
    return err(DescriptionReviewErrors.bodyFileIsAuthoringFile({ path }));
  }
  return ok(source);
}
