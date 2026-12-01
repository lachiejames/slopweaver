/**
 * A description review is prepared over the bytes a write sends, never the authoring file they were rendered from:
 * the authoring parser accepting the text whole is what refuses it, never a leading `---`.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { renderAuthoringFile } from "../../../../outbound/github/authoringFile.js";
import { descriptionReviewBodyInput } from "../../../../outbound/github/descriptionReviewBodyInput.js";
import { DescriptionReviewErrors } from "../../../../outbound/github/descriptionReviewErrors.js";
import { DescriptionReviewInputErrors } from "../../../../outbound/github/descriptionReviewInputErrors.js";
import { EXAMPLE_PR_FORM } from "../../../../outbound/github/formExample.js";

const PATH = "/work/pr-body.md";

describe("descriptionReviewBodyInput", () => {
  it("refuses an authoring file, naming the file and the write verb that prints the exact body", () => {
    const source = renderAuthoringFile({ form: EXAMPLE_PR_FORM });
    const refused = unwrapErr(descriptionReviewBodyInput({ path: PATH, source }));
    expect(refused).toStrictEqual(DescriptionReviewInputErrors.bodyFileIsAuthoringFile({ path: PATH }));
    expect(DescriptionReviewErrors.bodyFileIsAuthoringFile).toBe(DescriptionReviewInputErrors.bodyFileIsAuthoringFile);
    expect(refused.message).toBe(
      "/work/pr-body.md is a pull-request authoring file, not the body a write sends, so nothing was prepared. " +
        "Run the write verb (`github stack push` or `github pr update`) first: its refusal writes the exact body " +
        "and prints the `github pr review-prepare` command over it.",
    );
  });

  it("admits a rendered body unchanged", () => {
    const source = '<a href="#proof-of-the-solution"><img src="x" alt="risk: low"></a>\n\n<p>Explainer.</p>\n';
    expect(unwrap(descriptionReviewBodyInput({ path: PATH, source }))).toBe(source);
  });

  it("admits a body opening on `---` that the authoring parser declines", () => {
    const source = "---\nnot: a form\n---\n\nA body that opens on a rule.\n";
    expect(unwrap(descriptionReviewBodyInput({ path: PATH, source }))).toBe(source);
  });
});
