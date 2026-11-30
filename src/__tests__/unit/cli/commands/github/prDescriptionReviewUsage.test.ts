import { describe, expect, it } from "vitest";
import { parseGithubPrReviewReapArgs } from "../../../../../cli/commands/github/prDescriptionReviewCore.js";
import {
  GITHUB_PR_REVIEW_PREPARE_USAGE,
  GITHUB_PR_REVIEW_REAP_USAGE,
  GITHUB_PR_REVIEW_RECORD_USAGE,
} from "../../../../../cli/commands/github/prDescriptionReviewUsage.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

describe("the description-review usage lines", () => {
  it("opens each on its own verb's usage line", () => {
    expect(GITHUB_PR_REVIEW_PREPARE_USAGE.split("\n")[0]).toContain("usage: slopweaver github pr review-prepare ");
    expect(GITHUB_PR_REVIEW_RECORD_USAGE.split("\n")[0]).toContain("usage: slopweaver github pr review-record ");
    expect(GITHUB_PR_REVIEW_REAP_USAGE.split("\n")[0]).toBe(
      "usage: slopweaver github pr review-reap [--apply] [--json] [--home <dir>]",
    );
  });

  it("documents the flags each verb requires", () => {
    expect(GITHUB_PR_REVIEW_PREPARE_USAGE).toContain("--body-file <path>");
    expect(GITHUB_PR_REVIEW_PREPARE_USAGE).toContain(
      "an authoring file passed to --file is refused, since a write never sends those bytes",
    );
    expect(GITHUB_PR_REVIEW_RECORD_USAGE).toContain("--review <id>");
    expect(GITHUB_PR_REVIEW_REAP_USAGE).toContain("without it nothing is removed");
  });

  it("carries no wall of text: each line stays under 130 characters", () => {
    const longest = [GITHUB_PR_REVIEW_PREPARE_USAGE, GITHUB_PR_REVIEW_RECORD_USAGE, GITHUB_PR_REVIEW_REAP_USAGE]
      .flatMap((usage) => usage.split("\n"))
      .reduce((max, line) => Math.max(max, line.length), 0);
    expect(longest).toBeLessThan(130);
  });
});

describe("parseGithubPrReviewReapArgs", () => {
  it("counts only unless --apply is named", () => {
    expect(unwrap(parseGithubPrReviewReapArgs({ rest: [] }))).toEqual({ apply: false, home: undefined, json: false });
  });

  it("reads --apply, --json and --home", () => {
    const parsed = parseGithubPrReviewReapArgs({ rest: ["--apply", "--json", "--home", "/h"] });
    expect(unwrap(parsed)).toEqual({ apply: true, home: "/h", json: true });
  });

  it("refuses a flag it does not take, as a usage problem", () => {
    expect(unwrapErr(parseGithubPrReviewReapArgs({ rest: ["--force"] })).code).toBe("USAGE");
  });
});
