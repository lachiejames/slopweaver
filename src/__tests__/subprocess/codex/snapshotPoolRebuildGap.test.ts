/**
 * A pooled slot rebuilding while the repository it reads is moved away: the gap between the slot's
 * `git worktree remove` and its `git worktree add`, when no tree is registered against the repository and a reap that
 * cannot see the pool may take it. What this proves is the cost of that gap: the acquire fails, naming the
 * repository, reads no other tree, and leaves nothing behind it. Real git over a synthetic repository; the seam only
 * wraps the real runner to move the repository at that one instant.
 */
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runGitChecked } from "../../../codex/gitRun.js";
import type { SnapshotGit } from "../../../codex/snapshotCheckout.js";
import { acquirePooledSnapshot } from "../../../codex/snapshotPool.js";
import { unwrapErr } from "../../../lib/result.js";
import { readRegisteredTrees } from "../../../outbound/github/descriptionReviewReapTrees.js";
import { SNAPSHOT_POOL_IDENTITY_FILE } from "../../../worktree/snapshotPoolPath.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../tempGitRepo.js";

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh directory this file owns. */
function ownDir({ prefix }: { prefix: string }): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  fixtureDirs.push(dir);
  return dir;
}

/** A repository with one committed file, inside a directory this file owns. */
function seededRepo(): string {
  const dir = join(ownDir({ prefix: "slopweaver-gap-src-" }), "packet");
  gitInTemp({ args: ["init", "-q", dir], cwd: tmpdir() });
  gitInTemp({ args: ["config", "user.email", "test@example.com"], cwd: dir });
  gitInTemp({ args: ["config", "user.name", "Test"], cwd: dir });
  writeFileSync(join(dir, "body.md"), "one\n");
  gitInTemp({ args: ["add", "-A"], cwd: dir });
  gitInTemp({ args: ["commit", "-qm", "seed"], cwd: dir });
  return dir;
}

describe("a pooled slot rebuilding while its repository is moved away", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("fails naming the repository, reads no other tree, and leaves no tree or registration behind", () => {
    const repoRoot = seededRepo();
    const poolParent = ownDir({ prefix: "slopweaver-gap-pool-" });
    const first = acquirePooledSnapshot({ poolParent, repoRoot })._unsafeUnwrap();
    first.release();
    const slot = dirname(first.path);
    // A checkout record that no longer matches sends the next acquire down the rebuild: remove, then add.
    writeFileSync(join(slot, "checkout"), "not this checkout\n");
    const moved = `${repoRoot}-moved`;
    const calls: string[] = [];
    let deregistered = false;
    const git: SnapshotGit = (call) => {
      if (deregistered && call.args.includes("add")) {
        renameSync(repoRoot, moved);
      }
      calls.push(`${call.label} in ${call.cwd === repoRoot ? "the repository" : call.cwd}`);
      const out = runGitChecked(call);
      if (call.args.includes("remove")) {
        deregistered = true;
      }
      return out;
    };

    const error = unwrapErr(acquirePooledSnapshot({ git, poolParent, repoRoot }));

    expect([error.kind, error.operation, error.path]).toStrictEqual(["io", "codex.acquirePooledSnapshot", repoRoot]);
    expect(calls.slice(-3)).toStrictEqual([
      "git worktree remove in the repository",
      "git worktree add in the repository",
      "git worktree remove in the repository",
    ]);
    expect(readdirSync(first.poolRoot!)).toStrictEqual([SNAPSHOT_POOL_IDENTITY_FILE]);
    expect([existsSync(repoRoot), readRegisteredTrees({ repoRoot: moved })]).toStrictEqual([
      false,
      { kind: "read", trees: [] },
    ]);
  });
});
