/*
 * The `archived` class: a clean, cold pre-cut tree another remote carries, held ONLY by the two rules that say origin
 * lacks its commits. Every other firing rule keeps the ordinary verdict, so a dirty pre-cut tree is still `salvaged`.
 */
import { describe, expect, it } from "vitest";

import { archivedDecision } from "../../../../worktree/pruneArchivedClass.js";
import type { ArchivedWitness } from "../../../../worktree/pruneArchivedScan.js";
import { classifyWorktree, type WorktreeFacts } from "../../../../worktree/pruneClassify.js";
import { firingRules } from "../../../../worktree/pruneHoldRules.js";
import { classify, DAY_MS, facts, NOW_MS, OLDER_THAN_MS } from "./harness.js";

const WITNESS: ArchivedWitness = {
  branch: "refs/heads/main",
  head: "86144d588aaabbbbccccddddeeeeffff00001111",
  remote: "archive",
};

/** A clean branch-backed pre-cut tree, two days cold, its one commit on no origin ref and on `archive/main`. */
const preCut = (over: Partial<WorktreeFacts> = {}): Partial<WorktreeFacts> => ({
  archivedBy: WITNESS,
  branch: "pre-cut-work",
  foreignHistory: true,
  lastActivityMs: NOW_MS - 2 * DAY_MS,
  mergedIntoTrunk: false,
  unbackedCommits: 1,
  ...over,
});

/** The same tree detached, its HEAD on no origin ref. */
const preCutDetached = (over: Partial<WorktreeFacts> = {}): Partial<WorktreeFacts> =>
  preCut({
    branch: null,
    headOnRemoteRef: null,
    headSha: WITNESS.head,
    mergedIntoTrunk: null,
    unbackedCommits: null,
    ...over,
  });

describe("a clean pre-cut tree another remote carries is `archived`", () => {
  it("on a branch whose commits origin lacks: removed with the branch kept, the witness and floor carried", () => {
    const verdict = classify(preCut());

    expect(verdict.cls).toBe("archived");
    expect(verdict.deleteBranch).toBe(false);
    expect(verdict.archivedBy).toEqual(WITNESS);
    expect(verdict.scannedHead).toBe(WITNESS.head);
    expect(verdict.activityFloorMs).toBe(OLDER_THAN_MS);
    expect(verdict.reason).toBe(
      "a pre-cut history origin's trunk does not reach, clean, untouched 2d, and archive/main contains its HEAD " +
        "86144d58 — the apply asks both remotes again, pins the HEAD and removes the tree with nothing pushed, the branch kept",
    );
  });

  it("detached, its HEAD on no origin ref", () => {
    expect(classify(preCutDetached()).cls).toBe("archived");
  });

  it("past the week-old waiver too, rather than `salvaged`, whose history check would only decline it", () => {
    expect(classify(preCut({ lastActivityMs: NOW_MS - 10 * DAY_MS })).cls).toBe("archived");
  });

  it("whatever --no-salvage sets the waiver to, because it pushes nothing", () => {
    const verdict = classifyWorktree({
      facts: facts(preCut()),
      nowMs: NOW_MS,
      nukeAfterMs: Number.POSITIVE_INFINITY,
      olderThanMs: OLDER_THAN_MS,
    });
    expect(verdict.cls).toBe("archived");
  });
});

describe("anything else firing keeps the ordinary verdict", () => {
  it.each<[string, Partial<WorktreeFacts>, string]>([
    ["unreadable history", { foreignHistory: null }, "hold"],
    ["origin's own history", { foreignHistory: false }, "hold"],
    ["no carrier", { archivedBy: null }, "hold"],
    ["warm", { lastActivityMs: NOW_MS - DAY_MS / 2 }, "hold"],
    ["warm, its run closed", { lastActivityMs: NOW_MS - DAY_MS / 2, runClosed: true }, "hold"],
    ["dirty", { dirtyCount: 2 }, "hold"],
    ["dirty past the week", { dirtyCount: 2, lastActivityMs: NOW_MS - 10 * DAY_MS }, "salvaged"],
    ["a hidden edit", { hiddenFromStatus: 1 }, "hold"],
    ["ignored work", { ignoredWork: [".env.local"] }, "hold"],
    ["a stash", { stashes: 1 }, "hold"],
    ["locked", { locked: true }, "hold"],
    ["live", { liveRefs: ["live process 4242"] }, "hold"],
    ["merge state unknown", { mergedIntoTrunk: null }, "hold"],
    ["no activity stamp", { lastActivityMs: null }, "hold"],
    ["the main checkout", { isMainCheckout: true }, "hold"],
  ])("%s", (_name, over, cls) => {
    expect(classify(preCut(over)).cls).toBe(cls);
  });

  it("a pre-cut tree with nothing origin lacks is judged by the ordinary rules, never `archived`", () => {
    expect(classify(preCut({ unbackedCommits: 0 })).cls).toBe("pushed");
  });

  it("a tree whose scan never asked the archive facts is held as before", () => {
    const verdict = classify({
      branch: "pre-cut-work",
      lastActivityMs: NOW_MS - 2 * DAY_MS,
      mergedIntoTrunk: false,
      unbackedCommits: 1,
    });
    expect(verdict.cls).toBe("hold");
    expect(verdict.reason).toBe("1 commit(s) origin does not carry");
  });

  it("reads every firing rule by id, past the first, so a dirty pre-cut tree's dirt is seen beside its commits", () => {
    expect(firingRules({ facts: facts(preCut({ dirtyCount: 2 })), nowMs: NOW_MS, olderThanMs: OLDER_THAN_MS })).toEqual(
      ["uncommitted", "deletions-off-trunk", "commits-off-origin"],
    );
    expect(firingRules({ facts: facts(preCutDetached()), nowMs: NOW_MS, olderThanMs: OLDER_THAN_MS })).toEqual([
      "detached-off-origin",
    ]);
  });

  it("admits nothing when no hold rule fires at all — such a tree is already the ordinary classes'", () => {
    expect(archivedDecision({ facts: facts(preCut()), firing: [], nowMs: NOW_MS, olderThanMs: OLDER_THAN_MS })).toBe(
      undefined,
    );
    expect(
      archivedDecision({
        facts: facts(preCut()),
        firing: ["commits-off-origin"],
        nowMs: NOW_MS,
        olderThanMs: OLDER_THAN_MS,
      })!.cls,
    ).toBe("archived");
  });
});
