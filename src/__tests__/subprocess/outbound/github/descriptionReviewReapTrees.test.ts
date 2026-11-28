/**
 * The reap against a packet repository's own `.git/worktrees`: a tree registered against the packet outside every
 * pool the reap takes keeps the spent preparation, read at the scan, before the rename and once more just before the
 * remove, and a registration that cannot be read keeps it too.
 */

import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createTreeSnapshot } from "../../../../codex/snapshot.js";
import { unwrap } from "../../../../lib/result.js";
import { decideDescriptionReviewReap } from "../../../../outbound/github/descriptionReviewReap.js";
import { scanDescriptionReviewReapFacts } from "../../../../outbound/github/descriptionReviewReapScan.js";
import { applyDescriptionReviewReapPlan } from "../../../../outbound/github/descriptionReviewReapStore.js";
import { PACKET_REPO_DIRNAME, preparationsDirectory } from "../../../../outbound/github/descriptionReviewStore.js";
import {
  leaseReapPool as poolFor,
  writeReapPreparation as preparationIn,
  REAP_NOW,
  scanAndReapAside as reapAside,
  scanAndReapOnce as reapOnce,
  releaseReapFixtures,
  reapScratchDir as scratchDir,
  selfContainedReapReceipt as selfContained,
  storeReapReceipt as store,
  reapWorld as world,
} from "../../../descriptionReviewReapFixture.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../tempGitRepo.js";

afterEach(() => {
  releaseReapFixtures();
});

describe("the reap reading trees registered against a packet", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("keeps a preparation a tree was registered against after the report, before any rename", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const scan = unwrap(scanDescriptionReviewReapFacts({ home, poolParent }));
    const plan = unwrap(decideDescriptionReviewReap({ facts: scan.facts }));
    const tree = join(scratchDir({ prefix: "sw-reap-added-" }), "tree");
    gitInTemp({ args: ["worktree", "add", "--detach", "-q", tree], cwd: repoRoot });
    const renamed: string[] = [];

    const outcome = applyDescriptionReviewReapPlan({
      afterAside: ({ trash }) => renamed.push(trash),
      home,
      ledgerPath,
      nowIso: REAP_NOW,
      plan,
      poolParent,
      preparationsRoot: scan.preparationsRoot,
      session: "test",
    });

    // Kept by the check before the rename: the aside step never ran, so no moved reason names a put-back.
    expect([plan.preparationsToTake.length, outcome.preparationsRemoved, outcome.movedSinceReport]).toEqual([1, 0, 1]);
    expect([renamed, outcome.movedReasons]).toEqual([[], []]);
    expect([existsSync(join(tree, ".git")), existsSync(join(repoRoot, ".git"))]).toEqual([true, true]);
  });

  it("keeps a spent preparation whose packet holds a pool under another temp folder, which it never removes", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const otherTemp = scratchDir({ prefix: "sw-reap-other-temp-" });
    const elsewhere = poolFor({ keep: false, poolParent: otherTemp, repoRoot });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.preparationsToTake.length, plan.retained.heldByTree, outcome.preparationsRemoved]).toEqual([0, 1, 0]);
    expect([existsSync(join(repoRoot, ".git")), existsSync(elsewhere)]).toEqual([true, true]);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("keeps a spent preparation while a fresh snapshot of its packet is held outside every pool", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "BROKEN" }) });
    const fresh = unwrap(createTreeSnapshot({ repoRoot, stagingParent: scratchDir({ prefix: "sw-reap-fresh-" }) }));
    let reaped: ReturnType<typeof reapOnce>;
    try {
      reaped = reapOnce({ home, ledgerPath, poolParent });
    } finally {
      fresh.release();
    }

    expect([reaped.plan.retained.heldByTree, reaped.outcome.preparationsRemoved]).toEqual([1, 0]);
    expect(existsSync(join(repoRoot, ".git"))).toBe(true);
  });

  it("keeps a spent preparation whose registration has no gitdir file yet, since unknown is live", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    mkdirSync(join(repoRoot, ".git", "worktrees", "being-added"), { recursive: true });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.heldByTree, outcome.preparationsRemoved]).toEqual([1, 0]);
    expect(existsSync(repoRoot)).toBe(true);
  });

  it("takes a spent preparation whose only registration names a tree that is gone", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const stale = join(repoRoot, ".git", "worktrees", "stale");
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "gitdir"), `${join(scratchDir({ prefix: "sw-reap-gone-" }), "removed")}/.git\n`);

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.heldByTree, outcome.preparationsRemoved]).toEqual([0, 1]);
    expect(existsSync(join(preparationsDirectory({ home }), "prep-a"))).toBe(false);
  });

  it("reads a tree real `git worktree add` registered as held, and as stale once its directory is gone", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const tree = join(scratchDir({ prefix: "sw-reap-real-add-" }), "tree");
    gitInTemp({ args: ["worktree", "add", "--detach", "-q", tree], cwd: repoRoot });

    const held = reapOnce({ home, ledgerPath, poolParent });
    rmSync(tree, { force: true, recursive: true });
    const stale = reapOnce({ home, ledgerPath, poolParent });

    expect([held.plan.retained.heldByTree, held.outcome.preparationsRemoved]).toEqual([1, 0]);
    expect([stale.plan.retained.heldByTree, stale.outcome.preparationsRemoved]).toEqual([0, 1]);
    expect(existsSync(join(preparationsDirectory({ home }), "prep-a"))).toBe(false);
  });

  it("skips a plain file in the registrations directory, which git never writes there", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    mkdirSync(join(repoRoot, ".git", "worktrees"), { recursive: true });
    writeFileSync(join(repoRoot, ".git", "worktrees", ".DS_Store"), "finder\n");

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.heldByTree, outcome.preparationsRemoved]).toEqual([0, 1]);
  });

  it.each([
    {
      shape: "a registrations path that is a file",
      write: ({ git }: { git: string }) => writeFileSync(join(git, "worktrees"), "not a directory\n"),
    },
    {
      shape: "a registration that is a link to a directory",
      write: ({ git }: { git: string }) => {
        const target = scratchDir({ prefix: "sw-reap-linked-registration-" });
        writeFileSync(join(target, "gitdir"), `${target}/.git\n`);
        mkdirSync(join(git, "worktrees"), { recursive: true });
        symlinkSync(target, join(git, "worktrees", "linked"));
      },
    },
    {
      shape: "a gitdir naming no `.git`",
      write: ({ git }: { git: string }) => {
        mkdirSync(join(git, "worktrees", "malformed"), { recursive: true });
        writeFileSync(join(git, "worktrees", "malformed", "gitdir"), "/somewhere/else\n");
      },
    },
    {
      shape: "a relative gitdir",
      write: ({ git }: { git: string }) => {
        mkdirSync(join(git, "worktrees", "relative"), { recursive: true });
        writeFileSync(join(git, "worktrees", "relative", "gitdir"), "../../../tree/.git\n");
      },
    },
  ])("keeps a spent preparation over $shape, since unknown is live", ({ write }) => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    write({ git: join(repoRoot, ".git") });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.heldByTree, outcome.preparationsRemoved]).toEqual([1, 0]);
    expect(existsSync(join(repoRoot, ".git"))).toBe(true);
  });

  it("puts a preparation back when a tree is registered against it just after the rename aside", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const tree = scratchDir({ prefix: "sw-reap-late-tree-" });

    const { outcome } = reapAside({
      afterAside: ({ trash }) => {
        const late = join(trash, PACKET_REPO_DIRNAME, ".git", "worktrees", "late");
        mkdirSync(late, { recursive: true });
        writeFileSync(join(late, "gitdir"), `${tree}/.git\n`);
      },
      home,
      ledgerPath,
      poolParent,
    });

    expect([outcome.preparationsRemoved, outcome.movedSinceReport, outcome.failures.length]).toEqual([0, 1, 0]);
    expect(outcome.movedReasons.map((moved) => moved.code)).toEqual(["REAP_TREE_REGISTERED"]);
    expect(existsSync(join(repoRoot, ".git", "worktrees", "late", "gitdir"))).toBe(true);
    expect(existsSync(ledgerPath)).toBe(false);
  });
});
