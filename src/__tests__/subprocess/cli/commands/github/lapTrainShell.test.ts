/**
 * `lapTrainShell.ts`'s publish over real git: a train branch is created on a bare remote and read back, reused only
 * at exactly the tested commit, and never moved off another one. `gitInTemp` per `src/__tests__/tempGitRepo.ts` for
 * every git this test runs itself.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { lapTrainSeams } from "../../../../../cli/commands/github/lapTrainShell.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh temporary directory this file removes after each test. */
function tempDir({ prefix }: { prefix: string }): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  fixtureDirs.push(dir);
  return dir;
}

/** A commit of `content`, written under an explicit identity so no ambient git configuration is read. */
function commit({ dir, content }: { dir: string; content: string }): string {
  writeFileSync(join(dir, "file.txt"), content);
  gitInTemp({ args: ["add", "-A"], cwd: dir });
  gitInTemp({
    args: [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      content,
    ],
    cwd: dir,
  });
  return gitInTemp({ args: ["rev-parse", "HEAD"], cwd: dir });
}

/** A checkout whose `origin` is a bare repository, as the lap's checkout fetches from GitHub. */
function checkoutWithOrigin(): { readonly work: string; readonly origin: string } {
  const origin = tempDir({ prefix: "lap-train-origin-" });
  gitInTemp({ args: ["init", "--bare", "-b", "main"], cwd: origin });
  const work = tempDir({ prefix: "lap-train-work-" });
  gitInTemp({ args: ["init", "-b", "main"], cwd: work });
  gitInTemp({ args: ["remote", "add", "origin", origin], cwd: work });
  return { origin, work };
}

/** The bare remote's tip of `branch`, empty when it has none. */
function originTip({ origin, branch }: { origin: string; branch: string }): string {
  return gitInTemp({ args: ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`], cwd: origin });
}

describe("publishTrain", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("creates the train branch at exactly the tested commit and reads it back", async () => {
    const { work, origin } = checkoutWithOrigin();
    const tested = commit({ content: "one", dir: work });
    const branch = `train/${tested}`;

    unwrap(await lapTrainSeams({ cwd: work }).publishTrain({ branch, sha: tested }));

    expect(originTip({ branch, origin })).toBe(tested);
  });

  it("reuses a train branch already at the tested commit", async () => {
    const { work, origin } = checkoutWithOrigin();
    const tested = commit({ content: "one", dir: work });
    const branch = `train/${tested}`;
    const seams = lapTrainSeams({ cwd: work });
    unwrap(await seams.publishTrain({ branch, sha: tested }));

    unwrap(await seams.publishTrain({ branch, sha: tested }));

    expect(originTip({ branch, origin })).toBe(tested);
  });

  it("reads the train branch back from the remote it pushed to when origin's push url differs from its fetch url", async () => {
    const { work, origin: fetchOrigin } = checkoutWithOrigin();
    const pushOrigin = tempDir({ prefix: "lap-train-push-" });
    gitInTemp({ args: ["init", "--bare", "-b", "main"], cwd: pushOrigin });
    gitInTemp({ args: ["remote", "set-url", "--push", "origin", pushOrigin], cwd: work });
    const tested = commit({ content: "one", dir: work });
    const branch = `train/${tested}`;

    unwrap(await lapTrainSeams({ cwd: work }).publishTrain({ branch, sha: tested }));

    expect(originTip({ branch, origin: pushOrigin })).toBe(tested);
    expect(originTip({ branch, origin: fetchOrigin })).toBe("");
  });

  it("refuses, and leaves untouched, a train branch standing at another commit", async () => {
    const { work, origin } = checkoutWithOrigin();
    const other = commit({ content: "one", dir: work });
    const tested = commit({ content: "two", dir: work });
    const branch = `train/${tested}`;
    gitInTemp({ args: ["push", "origin", `${other}:refs/heads/${branch}`], cwd: work });

    const refused = unwrapErr(await lapTrainSeams({ cwd: work }).publishTrain({ branch, sha: tested }));

    expect(refused.message).toBe(
      `${branch} already exists at ${other}, not the train's ${tested}; it was left untouched`,
    );
    expect(originTip({ branch, origin })).toBe(other);
  });
});
