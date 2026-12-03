/**
 * `github merge --description` takes body TEXT. A value shaped like a file path is refused at parse time,
 * because a passed path is matched by the guard as though it were the body.
 */
import { describe, expect, it } from "vitest";
import { isDescriptionFilePath, parseGithubMergeArgs } from "../../../../../cli/commands/github/mergeArgs.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

const TALK_BODY_FILE = "/Users/owner/.slopweaver/pr-description-reviews/pending/ff76e409e881c16b.md";
const FLEET_BODY_FILE =
  "/private/tmp/claude-501/-Users-owner-dev-slopweaver--claude-worktrees-noindex-fleet-resume-reseats-every-" +
  "resumable-session-at-once/6c72bbf3-d3f1-4ad3-9773-66f7609c0aaa/scratchpad/pr-body.md";

/** Every flag but `--description`, which each case supplies. */
const ARGV_BEFORE_DESCRIPTION: readonly string[] = ["--repo", "owner/name", "--base", "main", "--head", "feature"];

describe("isDescriptionFilePath", () => {
  it("refuses both measured body-file paths", () => {
    expect([TALK_BODY_FILE, FLEET_BODY_FILE].map((source) => isDescriptionFilePath({ source }))).toEqual([true, true]);
  });

  it("refuses a value with a local-file prefix or a document extension, in any case", () => {
    const sources = [
      "body.md",
      "scratch/body.txt",
      "BODY.MARKDOWN",
      "/tmp/body",
      "./body",
      "../body.html",
      "~/body.md",
      "file:///tmp/body.md",
    ];
    expect(sources.filter((source) => !isDescriptionFilePath({ source }))).toEqual([]);
  });

  it("keeps stdin, prose, single-token prose and a web address as body text", () => {
    const sources = [
      "-",
      "Reworks src/cli/commands/talk/offerRun.ts and the talk offer path.",
      "client/server",
      "scratch/body",
      "Update\u{200B}README.md",
      "Update\u{FEFF}README.md",
      "https://example.invalid/body.html",
    ];
    expect(sources.filter((source) => isDescriptionFilePath({ source }))).toEqual([]);
  });
});

describe("parseGithubMergeArgs --description", () => {
  it("refuses a body-file path and names the stdin form that reads it", () => {
    const parsed = parseGithubMergeArgs({ argv: [...ARGV_BEFORE_DESCRIPTION, "--description", TALK_BODY_FILE] });
    expect(unwrapErr(parsed)).toEqual([
      `--description takes the pull request's body text, not a file path; "${TALK_BODY_FILE}" was read as the ` +
        `body itself. Pipe the file in: --description - < ${TALK_BODY_FILE}`,
    ]);
  });

  it("accepts body text that mentions a path among other words", () => {
    const parsed = parseGithubMergeArgs({
      argv: [...ARGV_BEFORE_DESCRIPTION, "--description", "Removes src/cli/commands/fleet/resumeCold.ts."],
    });
    expect(unwrap(parsed).descriptionSource).toBe("Removes src/cli/commands/fleet/resumeCold.ts.");
  });

  it("reports only the missing flag when --description is absent", () => {
    const parsed = parseGithubMergeArgs({ argv: [...ARGV_BEFORE_DESCRIPTION] });
    expect(unwrapErr(parsed)).toEqual(["--description is required"]);
  });
});
