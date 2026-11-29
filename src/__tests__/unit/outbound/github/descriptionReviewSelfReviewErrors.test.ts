/*
 * The description-review domain's two self-review failures, as a caller displays them. Pure; synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { DescriptionReviewSelfReviewErrors } from "../../../../outbound/github/descriptionReviewSelfReviewErrors.js";

describe("DescriptionReviewSelfReviewErrors.selfReviewRequired", () => {
  it("names the first three paths and counts the rest", () => {
    const paths = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"];
    const error = DescriptionReviewSelfReviewErrors.selfReviewRequired({ paths, why: "the pull request is new" });
    expect([error.code, error.paths]).toStrictEqual(["SELF_REVIEW_REQUIRED", paths]);
    expect(error.message).toContain("(src/a.ts, src/b.ts, src/c.ts and 2 more): the pull request is new.");
  });

  it("names every path when there are three or fewer", () => {
    const error = DescriptionReviewSelfReviewErrors.selfReviewRequired({ paths: ["src/a.ts"], why: "no round" });
    expect(error.message).toContain("(src/a.ts): no round.");
  });
});

describe("DescriptionReviewSelfReviewErrors.selfReviewReserved", () => {
  it("names the held head in the release command when a round is recorded", () => {
    const error = DescriptionReviewSelfReviewErrors.selfReviewReserved({
      heldHeadSha: "f".repeat(40),
      number: 7,
      owner: "acme",
      repo: "widgets",
    });
    expect(error.code).toBe("SELF_REVIEW_RESERVED");
    expect(error.message).toContain(
      `self-review release --repo acme/widgets --pr 7 --head ${"f".repeat(40)}\` and prepare this write again.`,
    );
  });

  it("says the lock is held with no round, and drops the head flag, when none is recorded", () => {
    const error = DescriptionReviewSelfReviewErrors.selfReviewReserved({
      heldHeadSha: null,
      number: 7,
      owner: "acme",
      repo: "widgets",
    });
    expect(error.message).toContain("(its lock is held with no round recorded)");
    expect(error.message).toContain("self-review release --repo acme/widgets --pr 7` and prepare this write again.");
  });
});
