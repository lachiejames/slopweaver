/** The fallback prepare's scope: the review diff, and the one tree it was cut from, captured with real git. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { captureFallbackScope } from "../../../../../cli/commands/codex/fallbackPrepareScope.js";
import { EXIT_ERROR, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";

const REAL_GIT = { timeout: REAL_GIT_TIMEOUT_MS };
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A `main` with one commit and a checked-out `feature` adding one line on top of it. */
function featureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-fps-"));
  dirs.push(dir);
  for (const args of [
    ["init", "--initial-branch=main"],
    ["config", "user.email", "dev@example.invalid"],
    ["config", "user.name", "Dev"],
  ]) {
    gitInTemp({ args, cwd: dir });
  }
  writeFileSync(join(dir, "a.txt"), "one\n");
  gitInTemp({ args: ["add", "-A"], cwd: dir });
  gitInTemp({ args: ["commit", "-m", "base"], cwd: dir });
  gitInTemp({ args: ["checkout", "-b", "feature"], cwd: dir });
  writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
  gitInTemp({ args: ["add", "-A"], cwd: dir });
  gitInTemp({ args: ["commit", "-m", "feature"], cwd: dir });
  return dir;
}

describe("captureFallbackScope", () => {
  it("binds the diff to the branch and HEAD it was cut from", REAL_GIT, () => {
    const repo = featureRepo();
    const scope = captureFallbackScope({ base: "main", maxDiffBytes: 1024 * 1024, repo });
    const head = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: repo }).trim();
    expect(scope).not.toBe(EXIT_ERROR);
    expect(scope).not.toBe(EXIT_USAGE);
    const { diff, tree } = scope as Exclude<typeof scope, number>;
    expect([tree.branch, tree.headSha, diff.text.includes("+two")]).toEqual(["feature", head, true]);
  });

  it("refuses as a usage error a diff over the byte bound, binding nothing", REAL_GIT, () => {
    expect(captureFallbackScope({ base: "main", maxDiffBytes: 1, repo: featureRepo() })).toBe(EXIT_USAGE);
  });

  it("stops with an error on a base the checkout does not have", REAL_GIT, () => {
    expect(captureFallbackScope({ base: "no-such-ref", maxDiffBytes: 1024 * 1024, repo: featureRepo() })).toBe(
      EXIT_ERROR,
    );
  });
});
