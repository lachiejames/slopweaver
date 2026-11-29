/**
 * Removing one snapshot pool against a REAL git repository and real process liveness: every slot goes and git
 * forgets every tree, or — while any holder is live, or the directory holds something the pool did not write —
 * nothing is removed and every lease this removal took is put back.
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { packetCommonGitDir } from "../../../cli/commands/codex/descriptionReviewPoolReclaim.js";
import type { TreeSnapshot } from "../../../codex/snapshot.js";
import { acquirePooledSnapshot } from "../../../codex/snapshotPool.js";
import { type PoolRepository, reclaimSnapshotPool } from "../../../codex/snapshotPoolReclaim.js";
import { unwrapErr } from "../../../lib/result.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../tempGitRepo.js";

const minted: string[] = [];
const held: TreeSnapshot[] = [];

afterEach(() => {
  for (const snapshot of held.splice(0)) {
    snapshot.release();
  }
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A directory this file removes after each test. */
function scratchDir({ prefix }: { prefix: string }): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  minted.push(dir);
  return dir;
}

/** A packet-shaped repository: one committed file, nothing else. */
function packetRepo(): string {
  const repoRoot = scratchDir({ prefix: "sw-reclaim-repo-" });
  const run = (...args: string[]): string => gitInTemp({ args, cwd: repoRoot });
  run("init", "-q");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test");
  writeFileSync(join(repoRoot, "body.md"), "a description\n");
  run("add", "-A");
  run("commit", "-qm", "packet");
  return repoRoot;
}

/** Git's own registration list, raw: `listWorktrees` omits pool slots by design, so it cannot witness them. */
function registered({ repoRoot }: { repoRoot: string }): string {
  return gitInTemp({ args: ["worktree", "list", "--porcelain"], cwd: repoRoot });
}

/** The state markers in one slot directory. */
function slotMarkers({ slot }: { slot: string }): readonly string[] {
  return readdirSync(slot).filter((entry) => entry.startsWith("state."));
}

/** A pool of two slots: slot-0 still leased by this live process, slot-1 released. */
function twoSlotPool(): { repoRoot: string; poolRoot: string; ledgerPath: string; live: TreeSnapshot } {
  const repoRoot = packetRepo();
  const poolParent = scratchDir({ prefix: "sw-reclaim-pool-" });
  const live = acquirePooledSnapshot({ poolParent, repoRoot })._unsafeUnwrap();
  held.push(live);
  acquirePooledSnapshot({ poolParent, repoRoot })._unsafeUnwrap().release();
  const ledgerPath = join(scratchDir({ prefix: "sw-reclaim-home-" }), "home-reclaim.jsonl");
  return { ledgerPath, live, poolRoot: live.poolRoot!, repoRoot };
}

/** Remove the pool against a repository that is still there. */
function reclaim({ ledgerPath, poolRoot, repoRoot }: { ledgerPath: string; poolRoot: string; repoRoot: string }) {
  return reclaimGone({ ledgerPath, poolRoot, repository: { kind: "present", repoRoot } });
}

/** Remove the pool against either case of its repository. */
function reclaimGone({
  ledgerPath,
  poolRoot,
  repository,
}: {
  ledgerPath: string;
  poolRoot: string;
  repository: PoolRepository;
}) {
  return reclaimSnapshotPool({
    ledgerPath,
    nowIso: () => "2026-11-28T00:00:00.000Z",
    poolRoot,
    repository,
    session: "t",
  });
}

describe("reclaimSnapshotPool", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("removes every slot, deregisters every tree, and journals what it freed", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();
    expect(registered({ repoRoot })).toContain("slot-1");

    const removed = reclaim({ ledgerPath, poolRoot, repoRoot });

    expect(removed.isOk()).toBe(true);
    expect(removed._unsafeUnwrap().removedSlots).toBe(2);
    expect(removed._unsafeUnwrap().freedBytes).toBeGreaterThan(0);
    expect(existsSync(poolRoot)).toBe(false);
    expect(readdirSync(dirname(poolRoot))).toEqual([]);
    expect(registered({ repoRoot })).not.toContain("slot-");
    const row = JSON.parse(readFileSync(ledgerPath, "utf8").trim()) as Record<string, unknown>;
    expect([row["root"], row["takes"], row["removedEntries"], row["witnessHeld"]]).toEqual([
      "snapshot-pool",
      "description-review-pool",
      2,
      true,
    ]);
  });

  it("leaves the whole pool in place while one slot's holder is live, every other slot back to free", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    const liveMarkers = slotMarkers({ slot: dirname(live.path) });

    const refused = reclaim({ ledgerPath, poolRoot, repoRoot });

    expect(unwrapErr(refused).code).toBe("POOL_SLOT_HELD");
    expect(unwrapErr(refused).message).toBe("left the pool in place: slot-0 live-holder");
    expect(readdirSync(poolRoot).toSorted()).toEqual(["common-dir", "slot-0", "slot-1"]);
    expect(slotMarkers({ slot: dirname(live.path) })).toEqual(liveMarkers);
    expect(slotMarkers({ slot: join(poolRoot, "slot-1") })).toEqual(["state.free"]);
    expect(existsSync(join(live.path, "body.md"))).toBe(true);
    expect(registered({ repoRoot })).toContain("slot-1");
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("puts every claim back when the pool cannot be renamed aside", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();
    const pools = dirname(poolRoot);
    chmodSync(pools, 0o555);
    let refused: ReturnType<typeof reclaim>;
    try {
      refused = reclaim({ ledgerPath, poolRoot, repoRoot });
    } finally {
      chmodSync(pools, 0o755);
    }

    expect(unwrapErr(refused).code).toBe("POOL_REMOVE_FAILED");
    expect(
      readdirSync(poolRoot)
        .filter((entry) => entry.startsWith("slot-"))
        .toSorted(),
    ).toEqual(["slot-0", "slot-1"]);
    expect(slotMarkers({ slot: join(poolRoot, "slot-0") })).toEqual(["state.free"]);
    expect(slotMarkers({ slot: join(poolRoot, "slot-1") })).toEqual(["state.free"]);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("leaves the pool in place when it holds an entry the pool does not write", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();
    mkdirSync(join(poolRoot, ".mint-in-flight"));

    const refused = reclaim({ ledgerPath, poolRoot, repoRoot });

    expect(unwrapErr(refused).code).toBe("POOL_UNEXPECTED_ENTRY");
    expect(readdirSync(poolRoot).toSorted()).toEqual([".mint-in-flight", "common-dir", "slot-0", "slot-1"]);
    expect(slotMarkers({ slot: join(poolRoot, "slot-0") })).toEqual(["state.free"]);
    expect(registered({ repoRoot })).toContain("slot-0");
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("names every removal placeholder it could not remove, rather than dropping that failure", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();
    mkdirSync(join(poolRoot, ".mint-in-flight"));
    let refused: ReturnType<typeof reclaim> | undefined;
    try {
      refused = reclaimSnapshotPool({
        afterClaims: () => chmodSync(poolRoot, 0o555),
        ledgerPath,
        nowIso: () => "2026-11-28T00:00:00.000Z",
        poolRoot,
        repository: { kind: "present", repoRoot },
        session: "t",
      });
    } finally {
      chmodSync(poolRoot, 0o755);
    }

    const left = [2, 3, 4, 5, 6, 7].map((index) => join(poolRoot, `slot-${String(index)}`));
    expect(unwrapErr(refused).code).toBe("POOL_UNEXPECTED_ENTRY");
    expect(unwrapErr(refused).message).toBe(
      "left the pool in place: it holds 1 entr(ies) the pool does not write; a removal placeholder could not be " +
        `removed and is left at ${left.join(", ")}`,
    );
    expect(left.map((slot) => existsSync(slot))).toEqual([true, true, true, true, true, true]);
    expect(slotMarkers({ slot: join(poolRoot, "slot-0") })).toEqual(["state.free"]);
  });

  it("names the aside path a pool is left at when it was renamed aside and then could not be removed", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();
    const locked = join(poolRoot, "slot-0", "source-context");
    mkdirSync(locked);
    writeFileSync(join(locked, "copy.txt"), "stray\n");
    chmodSync(locked, 0o555);
    rmSync(repoRoot, { force: true, recursive: true });

    const refused = reclaimGone({
      ledgerPath,
      poolRoot,
      repository: { commonGitDir: join(repoRoot, ".git"), kind: "gone" },
    });

    const failure = unwrapErr(refused);
    const asides = readdirSync(dirname(poolRoot));
    const trash = join(dirname(poolRoot), asides[0]!);
    chmodSync(join(trash, "slot-0", "source-context"), 0o755);
    expect([failure.code, asides.length, asides[0]!.startsWith(".trash-"), existsSync(poolRoot)]).toEqual([
      "POOL_LEFT_ASIDE",
      1,
      true,
      false,
    ]);
    expect(failure.message).toContain(`the pool directory was renamed aside to ${trash} but could not be removed (`);
    expect(failure.message).toContain("); it is left there");
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("removes a pool whose repository is gone, a stray inside a slot with it, and journals it", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();
    mkdirSync(join(poolRoot, "slot-0", "source-context", "nested"), { recursive: true });
    writeFileSync(join(poolRoot, "slot-0", "source-context", "nested", "copy.txt"), "stray\n");
    rmSync(repoRoot, { force: true, recursive: true });

    const removed = reclaimGone({
      ledgerPath,
      poolRoot,
      repository: { commonGitDir: join(repoRoot, ".git"), kind: "gone" },
    });

    expect(removed._unsafeUnwrap().removedSlots).toBe(2);
    expect(removed._unsafeUnwrap().freedBytes).toBeGreaterThan(0);
    expect(readdirSync(dirname(poolRoot))).toEqual([]);
    const row = JSON.parse(readFileSync(ledgerPath, "utf8").trim()) as Record<string, unknown>;
    expect([row["root"], row["takes"], row["removedEntries"], row["witnessHeld"]]).toEqual([
      "snapshot-pool",
      "description-review-pool",
      2,
      true,
    ]);
  });

  it("leaves a pool in place when the repository read as gone is there again, every claim put back", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();

    const refused = reclaimGone({
      ledgerPath,
      poolRoot,
      repository: { commonGitDir: join(repoRoot, ".git"), kind: "gone" },
    });

    expect(unwrapErr(refused).code).toBe("POOL_REPOSITORY_REAPPEARED");
    expect(unwrapErr(refused).message).toBe(
      `left the pool in place: something is at ${join(repoRoot, ".git")} again, so its slots may belong to that repository`,
    );
    expect(readdirSync(poolRoot).toSorted()).toEqual(["common-dir", "slot-0", "slot-1"]);
    expect(slotMarkers({ slot: join(poolRoot, "slot-0") })).toEqual(["state.free"]);
    expect(slotMarkers({ slot: join(poolRoot, "slot-1") })).toEqual(["state.free"]);
    expect(registered({ repoRoot })).toContain("slot-1");
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("removes a pool whose identity still reads what the caller judged it by, and keeps one rewritten since", () => {
    const kept = twoSlotPool();
    kept.live.release();
    rmSync(kept.repoRoot, { force: true, recursive: true });
    const judged = join(kept.repoRoot, ".git");
    writeFileSync(join(kept.poolRoot, "common-dir"), "/elsewhere/preparations/other/repo/.git");
    const removed = twoSlotPool();
    removed.live.release();
    rmSync(removed.repoRoot, { force: true, recursive: true });
    const removedGitDir = join(removed.repoRoot, ".git");
    writeFileSync(join(removed.poolRoot, "common-dir"), removedGitDir);

    const reclaimJudged = ({ identity, poolRoot }: { identity: string; poolRoot: string }) =>
      reclaimSnapshotPool({
        identity,
        ledgerPath: kept.ledgerPath,
        nowIso: () => "2026-11-28T00:00:00.000Z",
        poolRoot,
        repository: { commonGitDir: identity, kind: "gone" },
        session: "t",
      });
    const refused = reclaimJudged({ identity: judged, poolRoot: kept.poolRoot });
    const taken = reclaimJudged({ identity: removedGitDir, poolRoot: removed.poolRoot });

    expect(unwrapErr(refused).code).toBe("POOL_IDENTITY_CHANGED");
    expect(unwrapErr(refused).message).toBe(
      `left the pool in place: its identity file no longer reads ${judged}, so it may be another repository's`,
    );
    expect(slotMarkers({ slot: join(kept.poolRoot, "slot-0") })).toEqual(["state.free"]);
    expect(taken._unsafeUnwrap().removedSlots).toBe(2);
    expect([existsSync(kept.poolRoot), existsSync(removed.poolRoot)]).toEqual([true, false]);
  });

  it("removes a packet's pool judged by the identity a description review's reclaim hands it", () => {
    const pool = twoSlotPool();
    pool.live.release();

    const removed = reclaimSnapshotPool({
      identity: packetCommonGitDir({ repoRoot: pool.repoRoot }),
      ledgerPath: pool.ledgerPath,
      nowIso: () => "2026-11-28T00:00:00.000Z",
      poolRoot: pool.poolRoot,
      repository: { kind: "present", repoRoot: pool.repoRoot },
      session: "t",
    });

    expect(removed._unsafeUnwrap().removedSlots).toBe(2);
    expect(existsSync(pool.poolRoot)).toBe(false);
  });

  it("reads a dangling link at a gone repository's common git dir as something there, and keeps the pool", () => {
    const { ledgerPath, live, poolRoot, repoRoot } = twoSlotPool();
    live.release();
    rmSync(repoRoot, { force: true, recursive: true });
    mkdirSync(repoRoot);
    symlinkSync(join(repoRoot, "nowhere"), join(repoRoot, ".git"));

    const refused = reclaimGone({
      ledgerPath,
      poolRoot,
      repository: { commonGitDir: join(repoRoot, ".git"), kind: "gone" },
    });

    expect(unwrapErr(refused).code).toBe("POOL_REPOSITORY_REAPPEARED");
    expect(readdirSync(poolRoot).toSorted()).toEqual(["common-dir", "slot-0", "slot-1"]);
    expect(existsSync(ledgerPath)).toBe(false);
  });
});
