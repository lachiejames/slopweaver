/**
 * Which alias of a path a description names, and which large removals that excused — the half of the
 * unmentioned-deletion rule a seat reads to predict its verdict before merging.
 */
import { describe, expect, it } from "vitest";
import {
  type DiffPath,
  descriptionExcusedDeletions,
  matchedPathAlias,
  unmentionedDeletions,
} from "../../../../outbound/github/mergeGuard.js";

/** Three removals under `fleet/`, from a body that names the `fleet` directory and none of the files. */
const PR_236_DIFF: readonly DiffPath[] = [
  { deleted: 49, path: "src/cli/commands/fleet/recoveryRun.ts", status: "modified" },
  { deleted: 254, path: "src/cli/commands/fleet/resumeCold.ts", status: "deleted" },
  { deleted: 120, path: "src/cli/commands/fleet/resumeRun.ts", status: "modified" },
];

describe("matchedPathAlias", () => {
  it("names the holding directory when that is all the description says", () => {
    expect(
      PR_236_DIFF.map((entry) =>
        matchedPathAlias({ description: "`fleet resume` reseats every session", path: entry.path }),
      ),
    ).toEqual(["fleet", "fleet", "fleet"]);
  });

  it("prefers the whole path, then the file name, over the directory", () => {
    const path = "src/cli/commands/talk/offerRun.ts";
    expect(matchedPathAlias({ description: `talk: offerRun.ts and ${path}`, path })).toBe(path);
    expect(matchedPathAlias({ description: "talk: offerRun.ts", path })).toBe("offerRun.ts");
  });

  it("matches case-insensitively and answers undefined when nothing is named", () => {
    const path = "src/cli/commands/talk/offerRun.ts";
    expect(matchedPathAlias({ description: "The TALK offer", path })).toBe("talk");
    expect(matchedPathAlias({ description: "the messenger card", path })).toBe(undefined);
  });
});

describe("descriptionExcusedDeletions", () => {
  it("lists every removal the directory name excused, in diff order", () => {
    expect(
      descriptionExcusedDeletions({ deletionThreshold: 40, description: "the fleet resume", diff: PR_236_DIFF }),
    ).toEqual([
      { alias: "fleet", deleted: 49, path: "src/cli/commands/fleet/recoveryRun.ts" },
      { alias: "fleet", deleted: 254, path: "src/cli/commands/fleet/resumeCold.ts" },
      { alias: "fleet", deleted: 120, path: "src/cli/commands/fleet/resumeRun.ts" },
    ]);
  });

  it("counts a modified file at the threshold and not one below it, and a deleted file at any size", () => {
    const diff: readonly DiffPath[] = [
      { deleted: 39, path: "src/a/below.ts", status: "modified" },
      { deleted: 40, path: "src/a/at.ts", status: "modified" },
      { deleted: 1, path: "src/a/gone.ts", status: "deleted" },
    ];
    expect(
      descriptionExcusedDeletions({ deletionThreshold: 40, description: "the a area", diff }).map((e) => e.path),
    ).toEqual(["src/a/at.ts", "src/a/gone.ts"]);
  });

  it("excuses nothing the description does not name, which stays a finding", () => {
    const diff: readonly DiffPath[] = [{ deleted: 293, path: "src/cli/commands/talk/offerRun.ts", status: "modified" }];
    const description = "/Users/owner/.slopweaver/pr-description-reviews/pending/ff76e409e881c16b.md";
    expect(descriptionExcusedDeletions({ deletionThreshold: 40, description, diff })).toEqual([]);
    expect(unmentionedDeletions({ deletionThreshold: 40, description, diff }).map((f) => f.subject)).toEqual([
      "src/cli/commands/talk/offerRun.ts",
    ]);
  });
});
