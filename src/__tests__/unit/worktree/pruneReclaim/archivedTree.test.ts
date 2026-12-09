/*
 * A clean pre-cut tree another remote carries is removed with nothing pushed — against real git, two unrelated root
 * histories on two bare remotes, the shape of this checkout's own `origin` (public) and `archive` (pre-cut).
 *
 * The scan half proves the firewall: another remote's refs are read only for a history origin's trunk shares no root
 * with, so an origin-history commit the archive ALSO holds is never excused by it. The apply half proves every live
 * re-ask keeps the tree when it fails, and that a removal pins the HEAD, keeps the branch and pushes nothing.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { GithubPushEdges } from "../../../../admit/githubPush.js";
import { readGit } from "../../../../admit/gitTransport.js";
import { ok, unwrapErr } from "../../../../lib/result.js";
import { applyVerdict } from "../../../../worktree/pruneApply.js";
import { PINNED_ARCHIVED, pinArchived } from "../../../../worktree/pruneArchived.js";
import { type ArchivedWitness, scanArchivedFacts } from "../../../../worktree/pruneArchivedScan.js";
import { classifyWorktree, type PruneVerdict } from "../../../../worktree/pruneClassify.js";
import { realGit } from "../../../../worktree/pruneGit.js";
import { scanWorktree } from "../../../../worktree/pruneScan.js";
import type { HostJudge } from "../../../../worktree/salvageDestination.js";
import { gitInTemp, REAL_GIT_SUITE } from "../../../tempGitRepo.js";
import { COMMIT } from "./harness.js";

const dirs: string[] = [];

afterEach(() => {
  for (const each of dirs.splice(0)) {
    rmSync(each, { force: true, recursive: true });
  }
});

/** A fresh temp directory this file removes after each case. */
const tempDir = ({ name }: { name: string }): string => {
  const made = mkdtempSync(join(tmpdir(), `sw-archived-${name}-`));
  dirs.push(made);
  return made;
};

/** A one-commit repository on `main` holding `<name>.txt`, so two of them share no root. */
const rootHistory = ({ name }: { name: string }): string => {
  const repo = tempDir({ name });
  gitInTemp({ args: ["init", "-q", "-b", "main"], cwd: repo });
  writeFileSync(join(repo, `${name}.txt`), `${name}\n`);
  gitInTemp({ args: ["add", "-A"], cwd: repo });
  gitInTemp({ args: [...COMMIT, name], cwd: repo });
  return repo;
};

/** Every origin and archive here is a local path, which production's judge refuses; passed in, never defaulted. */
const LOCAL_PATH_HOST: HostJudge = () => true;

/** The production read edge, and a write edge that records each argv and changes nothing. */
const edges = (): { deps: GithubPushEdges; writes: string[] } => {
  const writes: string[] = [];
  return {
    deps: {
      out: () => undefined,
      readGit,
      writeGit: ({ args }) => {
        writes.push(args.join(" "));
        return ok(undefined);
      },
    },
    writes,
  };
};

/**
 * A clone of a public origin beside a bare `archive` remote of an unrelated history, and a CLEAN worktree on branch
 * `work` checked out at `start`.
 */
const seed = ({
  start,
}: {
  start: "archive/main" | "origin/main";
}): { archive: string; origin: string; repo: string; tree: string } => {
  const origin = tempDir({ name: "origin" });
  gitInTemp({ args: ["clone", "-q", "--bare", rootHistory({ name: "public" }), origin], cwd: origin });
  const archive = tempDir({ name: "archive" });
  gitInTemp({ args: ["clone", "-q", "--bare", rootHistory({ name: "precut" }), archive], cwd: archive });
  const repo = tempDir({ name: "clone" });
  gitInTemp({ args: ["clone", "-q", origin, repo], cwd: repo });
  gitInTemp({ args: ["remote", "add", "archive", archive], cwd: repo });
  gitInTemp({ args: ["fetch", "-q", "archive"], cwd: repo });
  const tree = join(tempDir({ name: "trees" }), "old-work");
  gitInTemp({ args: ["worktree", "add", "-q", "-b", "work", tree, start], cwd: repo });
  return { archive, origin, repo, tree };
};

/** The archive facts the scan reads for `tree`. */
const scanned = ({ repo, tree }: { repo: string; tree: string }): ReturnType<typeof scanArchivedFacts> =>
  scanArchivedFacts({ git: realGit, path: tree, repoRoot: repo, trunk: "refs/remotes/origin/main" });

/** An `archived` verdict for `tree` carrying `witness`, as the classifier writes one. */
const archivedVerdict = ({ tree, witness }: { tree: string; witness: ArchivedWitness }): PruneVerdict => ({
  archivedBy: witness,
  branch: "work",
  cls: "archived",
  deleteBranch: false,
  diskKib: null,
  dropsDeps: false,
  path: tree,
  reason: "a pre-cut history",
  scannedHead: witness.head,
});

describe("the scan reads another remote only for a history foreign to origin's trunk", REAL_GIT_SUITE, () => {
  it("names the archive branch carrying a clean pre-cut tree's HEAD", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const head = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: tree });

    expect(scanned({ repo, tree })).toEqual({
      archivedBy: { branch: "refs/heads/main", head, remote: "archive" },
      foreignHistory: true,
    });
  });

  it("never asks the archive about an origin-history commit, even one the archive also holds (the firewall)", () => {
    const { repo, tree } = seed({ start: "origin/main" });
    writeFileSync(join(tree, "local.txt"), "a commit origin does not carry\n");
    gitInTemp({ args: ["add", "-A"], cwd: tree });
    gitInTemp({ args: [...COMMIT, "local"], cwd: tree });
    gitInTemp({ args: ["push", "-q", "archive", "work"], cwd: tree });
    gitInTemp({ args: ["fetch", "-q", "archive"], cwd: repo });
    const head = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: tree });

    expect(gitInTemp({ args: ["branch", "-r", "--contains", head], cwd: repo })).toBe("archive/work");
    expect(scanned({ repo, tree })).toEqual({ archivedBy: null, foreignHistory: false });
  });

  it("answers nothing for a shallow repository, where a cut boundary reads as a root", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const originMain = gitInTemp({ args: ["rev-parse", "origin/main"], cwd: repo });
    writeFileSync(join(repo, ".git", "shallow"), `${originMain}\n`);

    expect(gitInTemp({ args: ["rev-parse", "--is-shallow-repository"], cwd: tree })).toBe("true");
    expect(scanned({ repo, tree })).toEqual({ archivedBy: null, foreignHistory: null });
  });

  it("names no carrier when only a ref of an unconfigured namespace contains the HEAD", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const head = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: tree });
    gitInTemp({ args: ["update-ref", "refs/remotes/pr/151", head], cwd: repo });
    gitInTemp({ args: ["remote", "remove", "archive"], cwd: repo });

    expect(scanned({ repo, tree })).toEqual({ archivedBy: null, foreignHistory: true });
  });

  it("never names a second remote of origin's own url as the carrier, even one holding the pre-cut commit", () => {
    const { origin, repo, tree } = seed({ start: "archive/main" });
    const head = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: tree });
    gitInTemp({ args: ["remote", "add", "public", origin], cwd: repo });
    gitInTemp({ args: ["push", "-q", "public", "work:old"], cwd: tree });
    gitInTemp({ args: ["fetch", "-q", "public"], cwd: repo });
    gitInTemp({ args: ["remote", "remove", "archive"], cwd: repo });

    expect(gitInTemp({ args: ["branch", "-r", "--contains", head], cwd: repo })).toBe("public/old");
    expect(scanned({ repo, tree })).toEqual({ archivedBy: null, foreignHistory: true });
  });

  it("classifies the scanned tree `archived` a day after it was last touched, before the week-old waiver", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const facts = scanWorktree({
      liveRefs: [],
      mainCheckout: repo,
      openPullRequests: [],
      repoRoot: repo,
      runsDir: tempDir({ name: "runs" }),
      trunk: "refs/remotes/origin/main",
      worktree: { branch: "work", path: tree },
    });
    const day = 86_400_000;
    const verdict = classifyWorktree({ facts, nowMs: Date.now() + 2 * day, nukeAfterMs: 7 * day, olderThanMs: day });

    expect(facts.unbackedCommits).toBe(1);
    expect(verdict.cls).toBe("archived");
    expect(verdict.deleteBranch).toBe(false);
    expect(verdict.archivedBy!.remote).toBe("archive");
  });
});

describe("an archived tree goes only once both remotes answer again over the wire", REAL_GIT_SUITE, () => {
  it("pins the HEAD, removes the tree, keeps the branch and writes nothing through the push edges", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;
    const { deps, writes } = edges();

    const outcome = applyVerdict({
      archive: { deps, host: LOCAL_PATH_HOST },
      repoRoot: repo,
      verdict: archivedVerdict({ tree, witness }),
    });

    expect(outcome.declined).toBe(null);
    expect(outcome.treeRemoved).toBe(true);
    expect(existsSync(tree)).toBe(false);
    expect(gitInTemp({ args: ["rev-parse", "refs/heads/work"], cwd: repo })).toBe(witness.head);
    expect(gitInTemp({ args: ["rev-parse", `${PINNED_ARCHIVED}${witness.head}`], cwd: repo })).toBe(witness.head);
    expect(writes).toEqual([]);
  });

  it("keeps it when the archive deleted the branch and only a stale tracking ref still names it", () => {
    const { archive, repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;
    gitInTemp({ args: ["update-ref", "-d", "refs/heads/main"], cwd: archive });

    const pinned = pinArchived({
      deps: edges().deps,
      git: realGit,
      host: LOCAL_PATH_HOST,
      path: tree,
      repoRoot: repo,
      witness,
    });

    expect(unwrapErr(pinned).code).toBe("NOT_CARRIED");
    expect(gitInTemp({ args: ["for-each-ref", PINNED_ARCHIVED], cwd: repo })).toBe("");
  });

  it("keeps it when the HEAD the live check judged is not the one the scan found", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;
    writeFileSync(join(tree, "later.txt"), "committed after the scan\n");
    gitInTemp({ args: ["add", "-A"], cwd: tree });
    gitInTemp({ args: [...COMMIT, "later"], cwd: tree });

    const pinned = pinArchived({
      deps: edges().deps,
      git: realGit,
      host: LOCAL_PATH_HOST,
      path: tree,
      repoRoot: repo,
      witness,
    });

    expect(unwrapErr(pinned).code).toBe("HEAD_MOVED");
  });

  it("keeps an origin-history tree whatever witness its verdict carries, before the archive is asked", () => {
    const { repo, tree } = seed({ start: "origin/main" });
    const head = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: tree });

    const pinned = pinArchived({
      deps: edges().deps,
      git: realGit,
      host: LOCAL_PATH_HOST,
      path: tree,
      repoRoot: repo,
      witness: { branch: "refs/heads/main", head, remote: "archive" },
    });

    expect(unwrapErr(pinned).code).toBe("ORIGIN_HISTORY");
  });

  it("keeps it in a shallow repository", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;
    const originMain = gitInTemp({ args: ["rev-parse", "origin/main"], cwd: repo });
    writeFileSync(join(repo, ".git", "shallow"), `${originMain}\n`);

    const pinned = pinArchived({
      deps: edges().deps,
      git: realGit,
      host: LOCAL_PATH_HOST,
      path: tree,
      repoRoot: repo,
      witness,
    });

    expect(unwrapErr(pinned).code).toBe("SHALLOW");
  });

  it("keeps it when origin's url fails the host judge, as production's does for a local path", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;

    const pinned = pinArchived({
      deps: edges().deps,
      git: realGit,
      host: () => false,
      path: tree,
      repoRoot: repo,
      witness,
    });

    expect(unwrapErr(pinned).code).toBe("HISTORY_UNJUDGED");
  });

  it("keeps the branch even when a hand-built verdict asks to delete it (the r2 Codex review)", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;
    gitInTemp({ args: ["update-ref", "refs/remotes/origin/main", witness.head], cwd: repo });

    const outcome = applyVerdict({
      archive: { deps: edges().deps, host: LOCAL_PATH_HOST },
      repoRoot: repo,
      verdict: { ...archivedVerdict({ tree, witness }), deleteBranch: true },
    });

    expect(outcome.treeRemoved).toBe(true);
    expect(outcome.branchDeleted).toBe(false);
    expect(gitInTemp({ args: ["rev-parse", "refs/heads/work"], cwd: repo })).toBe(witness.head);
  });

  it("keeps it when a file was written into it since the scan, by the ordinary last reads after the pin", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;
    writeFileSync(join(tree, "new.txt"), "written after the scan\n");

    const outcome = applyVerdict({
      archive: { deps: edges().deps, host: LOCAL_PATH_HOST },
      repoRoot: repo,
      verdict: archivedVerdict({ tree, witness }),
    });

    expect(outcome.treeRemoved).toBe(false);
    expect(outcome.declined).toBe("it carries a change, or its status could not be read, since the scan — kept");
    expect(gitInTemp({ args: ["rev-parse", `${PINNED_ARCHIVED}${witness.head}`], cwd: repo })).toBe(witness.head);
    expect(existsSync(join(tree, "new.txt"))).toBe(true);
  });

  it("keeps it when its carrier is a second name for origin's own url (the r1 Codex review)", () => {
    const { origin, repo, tree } = seed({ start: "archive/main" });
    const head = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: tree });
    gitInTemp({ args: ["remote", "add", "public", origin], cwd: repo });
    gitInTemp({ args: ["push", "-q", "public", "work:old"], cwd: tree });
    gitInTemp({ args: ["fetch", "-q", "public"], cwd: repo });

    const pinned = pinArchived({
      deps: edges().deps,
      git: realGit,
      host: LOCAL_PATH_HOST,
      path: tree,
      repoRoot: repo,
      witness: { branch: "refs/heads/old", head, remote: "public" },
    });

    expect(gitInTemp({ args: ["branch", "-r", "--contains", head, "--list", "public/*"], cwd: repo })).toBe(
      "public/old",
    );
    expect(unwrapErr(pinned).code).toBe("NOT_DISTINCT");
  });

  it("keeps it when the caller wired no live proof", () => {
    const { repo, tree } = seed({ start: "archive/main" });
    const witness = scanned({ repo, tree }).archivedBy!;

    const outcome = applyVerdict({ repoRoot: repo, verdict: archivedVerdict({ tree, witness }) });

    expect(outcome.treeRemoved).toBe(false);
    expect(outcome.declined).toBe("this caller wired no live proof of its carrier — kept");
    expect(existsSync(tree)).toBe(true);
  });
});
