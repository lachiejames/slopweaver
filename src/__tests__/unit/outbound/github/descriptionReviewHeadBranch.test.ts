/*
 * Whether the `--branch` a description review records is a branch its head commit is on: the pure verdict over the
 * refs a checkout lists, and the git read over a real throwaway repository holding two branches at different commits.
 * A label naming the OTHER branch is the case a Codex review found accepted. Synthetic values only.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrapErr } from "../../../../lib/result.js";
import {
  checkHeadBranchAtHead,
  headBranchVerdict,
  parseHeadBranchRefs,
} from "../../../../outbound/github/descriptionReviewHeadBranch.js";
import { gitInTemp } from "../../../tempGitRepo.js";

const HEAD = "a".repeat(40);
const ELSEWHERE = "b".repeat(40);

/** A fixed identity, no signing and no hooks, for every command that writes a commit. */
const IDENTITY = [
  "-c",
  "user.name=fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
];

describe("headBranchVerdict", () => {
  it("accepts a local branch at the head", () => {
    const refs = [{ ref: "refs/heads/feature", sha: HEAD }];
    expect(headBranchVerdict({ branch: "feature", headSha: HEAD, refs }).isOk()).toBe(true);
  });

  it("accepts the remote branch at the head when the local one has moved on", () => {
    const refs = [
      { ref: "refs/heads/feature", sha: ELSEWHERE },
      { ref: "refs/remotes/origin/feature", sha: HEAD },
    ];
    expect(headBranchVerdict({ branch: "feature", headSha: HEAD, refs }).isOk()).toBe(true);
  });

  it("refuses a branch whose every ref is at another commit, naming each", () => {
    const refs = [{ ref: "refs/heads/feature", sha: ELSEWHERE }];
    const refused = unwrapErr(headBranchVerdict({ branch: "feature", headSha: HEAD, refs }));
    expect(refused.code).toBe("HEAD_BRANCH_NOT_AT_HEAD");
    expect(refused.found).toEqual(refs);
    expect(refused.message).toContain("refs/heads/feature is at bbbbbbbbbbbb…");
  });

  it("refuses a branch the checkout holds no ref for", () => {
    const refused = unwrapErr(headBranchVerdict({ branch: "feature", headSha: HEAD, refs: [] }));
    expect(refused.code).toBe("HEAD_BRANCH_NOT_AT_HEAD");
    expect(refused.message).toContain("the checkout holds neither ref");
  });

  it("does not take a nested branch at the head for the named one", () => {
    const refs = [{ ref: "refs/heads/feature/nested", sha: HEAD }];
    const refused = unwrapErr(headBranchVerdict({ branch: "feature", headSha: HEAD, refs }));
    expect(refused.found).toEqual([]);
  });
});

describe("parseHeadBranchRefs", () => {
  it("reads one ref per line, the commit before the first space", () => {
    const raw = `${HEAD} refs/heads/feature\n${ELSEWHERE} refs/remotes/origin/feature\n`;
    expect(parseHeadBranchRefs({ raw })).toEqual([
      { ref: "refs/heads/feature", sha: HEAD },
      { ref: "refs/remotes/origin/feature", sha: ELSEWHERE },
    ]);
  });

  it("reads no refs from empty output", () => {
    expect(parseHeadBranchRefs({ raw: "" })).toEqual([]);
  });
});

describe("checkHeadBranchAtHead over a real checkout", () => {
  let repo: string;
  let featureA: string;
  let featureB: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "sw-head-branch-"));
    gitInTemp({ args: ["init", "--quiet", "--initial-branch=main"], cwd: repo });
    writeFileSync(join(repo, "count.ts"), "export const count = 1;\n");
    gitInTemp({ args: ["add", "--all"], cwd: repo });
    gitInTemp({ args: [...IDENTITY, "commit", "--quiet", "-m", "base"], cwd: repo });
    gitInTemp({ args: ["checkout", "--quiet", "-b", "feature-a"], cwd: repo });
    writeFileSync(join(repo, "count.ts"), "export const count = 2;\n");
    gitInTemp({ args: [...IDENTITY, "commit", "--quiet", "-am", "a"], cwd: repo });
    featureA = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: repo });
    gitInTemp({ args: ["checkout", "--quiet", "-b", "feature-b", "main"], cwd: repo });
    writeFileSync(join(repo, "count.ts"), "export const count = 3;\n");
    gitInTemp({ args: [...IDENTITY, "commit", "--quiet", "-am", "b"], cwd: repo });
    featureB = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: repo });
  });

  afterEach(() => {
    rmSync(repo, { force: true, recursive: true });
  });

  it("accepts feature-b reviewed as feature-b", () => {
    expect(checkHeadBranchAtHead({ branch: "feature-b", headSha: featureB, repoDir: repo }).isOk()).toBe(true);
  });

  it("refuses feature-b's head labelled feature-a, naming where feature-a is", () => {
    const refused = unwrapErr(checkHeadBranchAtHead({ branch: "feature-a", headSha: featureB, repoDir: repo }));
    expect(refused.code).toBe("HEAD_BRANCH_NOT_AT_HEAD");
    expect(refused.message).toContain(`refs/heads/feature-a is at ${featureA.slice(0, 12)}…`);
  });

  it("refuses a branch name differing only in case", () => {
    const refused = unwrapErr(checkHeadBranchAtHead({ branch: "Feature-B", headSha: featureB, repoDir: repo }));
    expect(refused.code).toBe("HEAD_BRANCH_NOT_AT_HEAD");
  });

  it("says git could not read the refs when the directory is no checkout", () => {
    const bare = mkdtempSync(join(tmpdir(), "sw-head-branch-none-"));
    const refused = unwrapErr(checkHeadBranchAtHead({ branch: "feature-b", headSha: featureB, repoDir: bare }));
    rmSync(bare, { force: true, recursive: true });
    expect(refused.code).toBe("HEAD_BRANCH_UNREADABLE");
  });
});
