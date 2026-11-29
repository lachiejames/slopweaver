import { describe, expect, it } from "vitest";

import { DescriptionReviewErrors } from "../../../../outbound/github/descriptionReviewErrors.js";
import { DescriptionReviewReadErrors } from "../../../../outbound/github/descriptionReviewReadErrors.js";

describe("DescriptionReviewReadErrors", () => {
  it("names a comments read that failed, carrying the provider's detail", () => {
    const error = DescriptionReviewReadErrors.commentsReadFailed({ detail: "page 2 truncated" });
    expect(error.code).toBe("COMMENTS_READ_FAILED");
    expect(error.message).toBe(
      "the pull request's existing comments could not be read whole, so no review can say the description answers to them: page 2 truncated",
    );
  });

  it("names a pull request read that failed, carrying the provider's detail", () => {
    const error = DescriptionReviewReadErrors.pullRequestReadFailed({ detail: "body is not a string" });
    expect(error.code).toBe("PULL_REQUEST_READ_FAILED");
    expect(error.message).toBe(
      "the pull request could not be read for its description review status: body is not a string",
    );
  });

  it("is the same builder the domain's factory spreads in", () => {
    expect(DescriptionReviewErrors.commentsReadFailed).toBe(DescriptionReviewReadErrors.commentsReadFailed);
    expect(DescriptionReviewErrors.pullRequestReadFailed).toBe(DescriptionReviewReadErrors.pullRequestReadFailed);
  });
});
