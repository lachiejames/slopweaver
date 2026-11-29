/*
 * `github pr review-record` releasing the packet it just recorded: the preparation and its snapshot pool go once the
 * receipt is stored, a live holder keeps both, and a release that cannot run says so without moving the exit code.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { TreeSnapshot } from "../../../../../codex/snapshot.js";
import { acquirePooledSnapshot } from "../../../../../codex/snapshotPool.js";
import { unwrap } from "../../../../../lib/result.js";
import { requireCleanDescriptionReview } from "../../../../../outbound/github/descriptionReviewGate.js";
import { receiptsDirectory } from "../../../../../outbound/github/descriptionReviewStore.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { SNAPSHOT_POOL_DIR } from "../../../../../worktree/snapshotPoolPath.js";
import { reapLedgerClasses } from "../../../../descriptionReviewReapFixture.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";
import { type DescriptionReviewWorld, descriptionReviewWorld } from "./prDescriptionReviewWorld.js";

describe("github pr review-record releasing its packet", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  let world: DescriptionReviewWorld;
  const held: TreeSnapshot[] = [];

  beforeEach(() => {
    world = descriptionReviewWorld();
  });

  afterEach(() => {
    for (const snapshot of held.splice(0)) {
      snapshot.release();
    }
    world.cleanUp();
  });

  /**
   * A pool slot over the packet, as a review takes one. The slot's snapshot commits in the packet repository, which
   * carries no identity of its own, so one is written to its config first: a runner with no global identity refuses.
   */
  function poolSlotOf({ poolParent, repoRoot }: { poolParent: string; repoRoot: string }): TreeSnapshot {
    gitInTemp({ args: ["config", "user.email", "fixture@example.invalid"], cwd: repoRoot });
    gitInTemp({ args: ["config", "user.name", "fixture"], cwd: repoRoot });
    return unwrap(acquirePooledSnapshot({ poolParent, repoRoot }));
  }

  /** Every reclaim-ledger row's root and class. */
  function ledgerClasses(): readonly string[] {
    return reapLedgerClasses({ ledgerPath: stateHomePaths({ home: world.home }).homeReclaimLedgerJsonl });
  }

  it("removes the preparation of a CLEAN review, journals it, and still opens the write", async () => {
    const prepared = await world.prepare();
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });

    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);

    expect([world.diagnostics, existsSync(prepared.repoRoot)]).toStrictEqual([[], false]);
    expect(ledgerClasses()).toStrictEqual(["pr-description-reviews/spent-preparation"]);
    const admitted = unwrap(requireCleanDescriptionReview({ description: world.described(), home: world.home }));
    expect([admitted.kind, admitted.receipt.reviewId]).toStrictEqual(["exact", "pass-1"]);
  });

  it("removes the preparation of a BROKEN review, which exits 1 on its verdict alone", async () => {
    const prepared = await world.prepare();
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "BROKEN" });

    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(1);

    expect([world.diagnostics, existsSync(prepared.repoRoot)]).toStrictEqual([[], false]);
  });

  it("answers a second recording of the same review as already reviewed once its packet is gone", async () => {
    const prepared = await world.prepare();
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });
    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);

    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(1);

    expect(world.diagnostics.at(-1)).toContain("already has its review (receipt id-");
  });

  it("keeps the packet and its pool while a live review holds a slot, and says so", async () => {
    const prepared = await world.prepare();
    const live = poolSlotOf({ poolParent: world.poolParent, repoRoot: prepared.repoRoot });
    held.push(live);
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });

    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);

    expect([existsSync(prepared.repoRoot), existsSync(live.poolRoot!)]).toStrictEqual([true, true]);
    expect(world.diagnostics).toStrictEqual([
      `review-record: the receipt is stored, but preparation ${prepared.preparation.preparationId} was kept: a live ` +
        "review holds its snapshot pool, a tree is registered against its packet, or its record moved; " +
        "`github pr review-reap` removes it once that clears",
    ]);
  });

  it("keeps the packet while a review under another temp folder holds a pool of it, and says so", async () => {
    const prepared = await world.prepare();
    const otherTemp = join(world.poolParent, "other-temp");
    mkdirSync(otherTemp, { recursive: true });
    const elsewhere = poolSlotOf({ poolParent: otherTemp, repoRoot: prepared.repoRoot });
    held.push(elsewhere);
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });

    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);

    expect([existsSync(prepared.repoRoot), existsSync(join(elsewhere.path, ".git"))]).toStrictEqual([true, true]);
    expect(world.diagnostics).toStrictEqual([
      `review-record: the receipt is stored, but preparation ${prepared.preparation.preparationId} was kept: a live ` +
        "review holds its snapshot pool, a tree is registered against its packet, or its record moved; " +
        "`github pr review-reap` removes it once that clears",
    ]);
  });

  it("prints its pool's failure even when the preparation itself went, leaving the exit code to the verdict", async () => {
    const prepared = await world.prepare();
    const idle = poolSlotOf({ poolParent: world.poolParent, repoRoot: prepared.repoRoot });
    idle.release();
    const locked = join(dirname(idle.path), "source-context");
    mkdirSync(join(locked, "nested"), { recursive: true });
    writeFileSync(join(locked, "nested", "copy.txt"), "stray\n");
    chmodSync(locked, 0o555);
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });
    const pools = dirname(idle.poolRoot!);

    let code: number;
    try {
      code = await world.record({ reviewId: "pass-1", session: "writer" });
    } finally {
      for (const aside of readdirSync(pools).filter((name) => name.startsWith(".trash-"))) {
        chmodSync(join(pools, aside, "slot-0", "source-context"), 0o755);
      }
    }

    const aside = readdirSync(pools).find((name) => name.startsWith(".trash-"));
    expect([code, existsSync(prepared.repoRoot), existsSync(idle.poolRoot!)]).toStrictEqual([0, false, false]);
    expect(world.diagnostics).toHaveLength(1);
    expect(world.diagnostics[0]).toContain(
      `review-record: the receipt is stored; POOL_LEFT_ASIDE: the pool directory was renamed aside to ${join(pools, aside!)} but could not be removed (`,
    );
  });

  it("keeps the packet when the store cannot be read whole, leaving the exit code to the verdict", async () => {
    const prepared = await world.prepare();
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });
    mkdirSync(receiptsDirectory({ home: world.home }), { recursive: true });
    writeFileSync(join(receiptsDirectory({ home: world.home }), `${"0".repeat(64)}.json`), "not a receipt\n");

    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);

    expect(existsSync(prepared.repoRoot)).toBe(true);
    expect(world.diagnostics[0]).toContain(
      `review-record: the receipt is stored, but preparation ${prepared.preparation.preparationId} was kept: nothing was removed: `,
    );
  });

  it("keeps the packet when the snapshot pools directory is a link, which the release never follows", async () => {
    const prepared = await world.prepare();
    world.codexPass({ ...prepared, artifactId: "pass-1", verdict: "CLEAN" });
    const elsewhere = join(world.poolParent, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    symlinkSync(elsewhere, join(world.poolParent, SNAPSHOT_POOL_DIR));

    expect(await world.record({ reviewId: "pass-1", session: "writer" })).toBe(0);

    expect(existsSync(prepared.repoRoot)).toBe(true);
    expect(world.diagnostics[0]).toContain("is not a directory (a link is never followed)");
  });
});
