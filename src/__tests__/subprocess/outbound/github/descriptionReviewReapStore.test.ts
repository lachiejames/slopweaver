/**
 * The reap's effectful edge against a synthetic home, real packet repositories and real snapshot pools: what the
 * scan reads, what an apply removes, and what it keeps when the world moved between the two. What a tree registered
 * against a packet keeps is `descriptionReviewReapTrees.test.ts`.
 */

import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { decideDescriptionReviewReap } from "../../../../outbound/github/descriptionReviewReap.js";
import { renameSizeAndRemove } from "../../../../outbound/github/descriptionReviewReapAside.js";
import { scanDescriptionReviewReapFacts } from "../../../../outbound/github/descriptionReviewReapScan.js";
import { applyDescriptionReviewReapPlan } from "../../../../outbound/github/descriptionReviewReapStore.js";
import { NEWEST_PREPARATION_SCHEMA } from "../../../../outbound/github/descriptionReviewShapes.js";
import {
  PACKET_REPO_DIRNAME,
  preparationsDirectory,
  receiptsDirectory,
} from "../../../../outbound/github/descriptionReviewStore.js";
import { SNAPSHOT_POOL_DIR } from "../../../../worktree/snapshotPoolPath.js";
import {
  reapLedgerClasses as ledgerClasses,
  REAP_NOW as NOW,
  leaseReapPool as poolFor,
  writeReapPreparation as preparationIn,
  scanAndReapAside as reapAside,
  scanAndReapOnce as reapOnce,
  releaseReapFixtures,
  packetReapReceipt as schemaTwo,
  reapScratchDir as scratchDir,
  selfContainedReapReceipt as selfContained,
  storeReapReceipt as store,
  reapWorld as world,
} from "../../../descriptionReviewReapFixture.js";
import { gitInTemp, REAL_GIT_TIMEOUT_MS } from "../../../tempGitRepo.js";

afterEach(() => {
  releaseReapFixtures();
});

describe("scanDescriptionReviewReapFacts and applyDescriptionReviewReapPlan", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("removes a reviewed packet's idle pool, then the preparation, and journals both", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const poolRoot = poolFor({ keep: false, poolParent, repoRoot });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.poolsToTake.length, plan.preparationsToTake.length]).toEqual([1, 1]);
    expect([outcome.poolsRemoved, outcome.preparationsRemoved, outcome.movedSinceReport]).toEqual([1, 1, 0]);
    expect(outcome.failures).toEqual([]);
    expect(outcome.freedBytes).toBeGreaterThan(0);
    expect([existsSync(poolRoot), existsSync(join(preparationsDirectory({ home }), "prep-a"))]).toEqual([false, false]);
    expect(ledgerClasses({ ledgerPath })).toEqual([
      "snapshot-pool/description-review-pool",
      "pr-description-reviews/spent-preparation",
    ]);
  });

  it("keeps a pool a live review holds, and the spent preparation behind it", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "BROKEN" }) });
    const poolRoot = poolFor({ keep: true, poolParent, repoRoot });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.liveOrUnknownPool, plan.retained.heldByPool]).toEqual([1, 1]);
    expect([outcome.poolsRemoved, outcome.preparationsRemoved]).toEqual([0, 0]);
    expect([existsSync(poolRoot), existsSync(repoRoot)]).toEqual([true, true]);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("keeps an unreviewed preparation and a schema-2 CLEAN one, takes a schema-2 BROKEN one", () => {
    const { home, ledgerPath, poolParent } = world();
    preparationIn({ home, preparationId: "prep-none" });
    const clean = preparationIn({ home, preparationId: "prep-clean" }).preparation;
    store({ home, receipt: schemaTwo({ receipt: selfContained({ preparation: clean, verdict: "CLEAN" }) }) });
    const broken = preparationIn({ home, preparationId: "prep-broken" }).preparation;
    store({ home, receipt: schemaTwo({ receipt: selfContained({ preparation: broken, verdict: "BROKEN" }) }) });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.noReceipt, plan.retained.cleanPacketReceipt]).toEqual([1, 1]);
    expect(plan.preparationsToTake.map((taken) => [taken.preparationId, taken.reason])).toEqual([
      ["prep-broken", "broken-packet-receipt"],
    ]);
    expect(outcome.preparationsRemoved).toBe(1);
    const there = ["prep-none", "prep-clean", "prep-broken"].map((id) =>
      existsSync(join(preparationsDirectory({ home }), id)),
    );
    expect(there).toEqual([true, true, false]);
  });

  it("keeps a preparation still being written, whose record is not there yet", () => {
    const { home, ledgerPath, poolParent } = world();
    mkdirSync(join(preparationsDirectory({ home }), "prep-writing", PACKET_REPO_DIRNAME), { recursive: true });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect(plan.retained.unrecorded).toBe(1);
    expect(outcome.preparationsRemoved).toBe(0);
    expect(existsSync(join(preparationsDirectory({ home }), "prep-writing"))).toBe(true);
  });

  it("keeps a preparation whose record predates every schema it reads, and still decides the rest", () => {
    const { home, ledgerPath, poolParent } = world();
    const old = join(preparationsDirectory({ home }), "prep-old");
    mkdirSync(join(old, PACKET_REPO_DIRNAME), { recursive: true });
    writeFileSync(
      join(old, "preparation.json"),
      `${JSON.stringify({ preparationId: "prep-old", schemaVersion: 1 })}\n`,
    );
    const { preparation } = preparationIn({ home, preparationId: "prep-spent" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.unreadable, outcome.preparationsRemoved]).toEqual([1, 1]);
    expect([existsSync(old), existsSync(join(preparationsDirectory({ home }), "prep-spent"))]).toEqual([true, false]);
  });

  it("skips a schema-1 receipt and a newer checkout's, and still refuses the whole run over any other unreadable one", () => {
    const { home, poolParent } = world();
    const receipts = receiptsDirectory({ home });
    mkdirSync(receipts, { recursive: true });
    writeFileSync(join(receipts, `${"1".repeat(64)}.json`), `${JSON.stringify({ schemaVersion: 1 })}\n`);
    // A newer checkout's receipt: it answered a packet schema this reader never wrote.
    writeFileSync(
      join(receipts, `${"4".repeat(64)}.json`),
      `${JSON.stringify({ preparationSchemaVersion: NEWEST_PREPARATION_SCHEMA + 1, schemaVersion: 7 })}\n`,
    );

    const skipped = scanDescriptionReviewReapFacts({ home, poolParent });
    writeFileSync(join(receipts, `${"2".repeat(64)}.json`), "{ not json\n");
    const refused = scanDescriptionReviewReapFacts({ home, poolParent });

    expect(unwrap(skipped).facts.receipts).toEqual([]);
    expect(unwrapErr(refused).code).toBe("REAP_SCAN_FAILED");
    expect(unwrapErr(refused).message).toContain(`${"2".repeat(64)}.json`);
  });

  it("refuses the whole run over a receipt name that is a dangling link, removing nothing", () => {
    const { home, poolParent } = world();
    const { preparation } = preparationIn({ home, preparationId: "prep-spent" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    symlinkSync(join(home, "nowhere.json"), join(receiptsDirectory({ home }), `${"3".repeat(64)}.json`));

    const scan = scanDescriptionReviewReapFacts({ home, poolParent });

    expect(unwrapErr(scan).code).toBe("REAP_SCAN_FAILED");
    expect(unwrapErr(scan).message).toContain(`receipt ${"3".repeat(64)}.json is listed but reads as no file`);
    expect(existsSync(join(preparationsDirectory({ home }), "prep-spent"))).toBe(true);
  });

  it("removes a pool stranded after its preparation went, stray directories included", () => {
    const { home, ledgerPath, poolParent } = world();
    const { repoRoot } = preparationIn({ home, preparationId: "prep-gone" });
    const poolRoot = poolFor({ keep: false, poolParent, repoRoot });
    mkdirSync(join(poolRoot, "slot-0", "source-context", "nested"), { recursive: true });
    writeFileSync(join(poolRoot, "slot-0", "source-context", "nested", "copy.txt"), "stray\n");
    rmSync(join(preparationsDirectory({ home }), "prep-gone"), { force: true, recursive: true });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect(plan.poolsToTake.map((pool) => pool.repository.kind)).toEqual(["gone"]);
    expect(outcome.poolsRemoved).toBe(1);
    expect(existsSync(poolRoot)).toBe(false);
  });

  it("leaves a pool keyed to a repository outside this home's preparations", () => {
    const { home, ledgerPath, poolParent } = world();
    preparationIn({ home, preparationId: "prep-a" });
    const elsewhere = scratchDir({ prefix: "sw-reap-other-" });
    gitInTemp({ args: ["init", "-q"], cwd: elsewhere });
    // The pool's snapshot commits in this repository, so the identity lives in its config, not on one command.
    gitInTemp({ args: ["config", "user.email", "t@example.com"], cwd: elsewhere });
    gitInTemp({ args: ["config", "user.name", "T"], cwd: elsewhere });
    gitInTemp({ args: ["commit", "-q", "--allow-empty", "-m", "x"], cwd: elsewhere });
    const poolRoot = poolFor({ keep: false, poolParent, repoRoot: elsewhere });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect(plan.retained.ineligiblePool).toBe(1);
    expect(outcome.poolsRemoved).toBe(0);
    expect(existsSync(poolRoot)).toBe(true);
  });

  it("counts a preparation whose pool appeared after the report as moved, and keeps it", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const scan = unwrap(scanDescriptionReviewReapFacts({ home, poolParent }));
    const plan = unwrap(decideDescriptionReviewReap({ facts: scan.facts }));
    poolFor({ keep: true, poolParent, repoRoot });

    const outcome = applyDescriptionReviewReapPlan({
      home,
      ledgerPath,
      nowIso: NOW,
      plan,
      poolParent,
      preparationsRoot: scan.preparationsRoot,
      session: "test",
    });

    expect([plan.preparationsToTake.length, outcome.preparationsRemoved, outcome.movedSinceReport]).toEqual([1, 0, 1]);
    expect(existsSync(repoRoot)).toBe(true);
  });

  it("carries the reason a pool a review took after the report was kept", () => {
    const { home, ledgerPath, poolParent } = world();
    const { repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    const poolRoot = poolFor({ keep: false, poolParent, repoRoot });
    const scan = unwrap(scanDescriptionReviewReapFacts({ home, poolParent }));
    const plan = unwrap(decideDescriptionReviewReap({ facts: scan.facts }));
    poolFor({ keep: true, poolParent, repoRoot });

    const outcome = applyDescriptionReviewReapPlan({
      home,
      ledgerPath,
      nowIso: NOW,
      plan,
      poolParent,
      preparationsRoot: scan.preparationsRoot,
      session: "test",
    });

    expect([plan.poolsToTake.length, outcome.poolsRemoved, outcome.failures]).toEqual([1, 0, []]);
    expect(outcome.movedReasons.map((moved) => moved.code)).toEqual(["POOL_SLOT_HELD"]);
    expect(outcome.movedReasons[0]!.message).toContain("left the pool in place: slot-0 ");
    expect(existsSync(poolRoot)).toBe(true);
  });

  it("puts a preparation back when its pool appears just after the rename aside, writing no ledger row", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });

    const { outcome } = reapAside({
      afterAside: ({ poolRoot }) => mkdirSync(poolRoot, { recursive: true }),
      home,
      ledgerPath,
      poolParent,
    });

    expect([outcome.preparationsRemoved, outcome.movedSinceReport, outcome.failures.length]).toEqual([0, 1, 0]);
    expect(outcome.movedReasons.map((moved) => moved.code)).toEqual(["REAP_POOL_APPEARED"]);
    expect(existsSync(join(repoRoot, ".git"))).toBe(true);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("names the aside path when the put-back finds its own name taken, and removes nothing", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const seen: string[] = [];

    const { outcome } = reapAside({
      afterAside: ({ directory, poolRoot, trash }) => {
        seen.push(trash);
        mkdirSync(poolRoot, { recursive: true });
        mkdirSync(join(directory, "taken"), { recursive: true });
      },
      home,
      ledgerPath,
      poolParent,
    });

    expect(outcome.failures.map((failure) => failure.code)).toEqual(["REAP_LEFT_ASIDE"]);
    expect(outcome.failures[0]!.message).toContain(`is left at ${seen[0]!}`);
    expect(existsSync(join(seen[0]!, PACKET_REPO_DIRNAME, ".git"))).toBe(true);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("puts a preparation back under its own name when a step before the remove throws, and removes nothing", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation, repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const seen: string[] = [];

    const { outcome } = reapAside({
      afterAside: ({ trash }) => {
        seen.push(trash);
        throw new Error("EACCES: synthetic");
      },
      home,
      ledgerPath,
      poolParent,
    });

    expect(outcome.failures).toEqual([
      {
        code: "REAP_PREPARATION_REMOVE_FAILED",
        message: "preparation prep-a could not be removed (EACCES: synthetic)",
      },
    ]);
    expect([existsSync(join(repoRoot, ".git")), existsSync(seen[0]!)]).toEqual([true, false]);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("names the aside path when a step before the remove throws and the put-back finds its own name taken", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const seen: string[] = [];

    const { outcome } = reapAside({
      afterAside: ({ directory, trash }) => {
        seen.push(trash);
        mkdirSync(join(directory, "taken"), { recursive: true });
        throw new Error("EACCES: synthetic");
      },
      home,
      ledgerPath,
      poolParent,
    });

    expect(outcome.failures.map((failure) => failure.code)).toEqual(["REAP_LEFT_ASIDE"]);
    expect(outcome.failures[0]!.message).toContain(`is left at ${seen[0]!}`);
    expect(existsSync(join(seen[0]!, PACKET_REPO_DIRNAME, ".git"))).toBe(true);
  });

  it("leaves a pool root that is a link, and the pool it points at", () => {
    const { home, ledgerPath, poolParent } = world();
    const { repoRoot } = preparationIn({ home, preparationId: "prep-a" });
    const real = poolFor({ keep: false, poolParent: scratchDir({ prefix: "sw-reap-real-pool-" }), repoRoot });
    mkdirSync(join(poolParent, SNAPSHOT_POOL_DIR), { recursive: true });
    const linked = join(poolParent, SNAPSHOT_POOL_DIR, basename(real));
    symlinkSync(real, linked);

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.ineligiblePool, plan.poolsToTake.length, outcome.poolsRemoved]).toEqual([1, 0, 0]);
    expect([existsSync(linked), existsSync(real)]).toEqual([true, true]);
  });

  it("keeps a preparation entry that is a link, and what it points at", () => {
    const { home, ledgerPath, poolParent } = world();
    const { preparation } = preparationIn({ home, preparationId: "prep-a" });
    store({ home, receipt: selfContained({ preparation, verdict: "CLEAN" }) });
    const moved = join(scratchDir({ prefix: "sw-reap-moved-" }), "prep-a");
    renameSync(join(preparationsDirectory({ home }), "prep-a"), moved);
    symlinkSync(moved, join(preparationsDirectory({ home }), "prep-a"));

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.unreadable, outcome.preparationsRemoved]).toEqual([1, 0]);
    expect(existsSync(join(moved, PACKET_REPO_DIRNAME, ".git"))).toBe(true);
  });

  it("reads an aside name in the preparations directory as unrecorded, and keeps it", () => {
    const { home, ledgerPath, poolParent } = world();
    const aside = join(preparationsDirectory({ home }), ".trash-0000");
    mkdirSync(join(aside, PACKET_REPO_DIRNAME), { recursive: true });

    const { outcome, plan } = reapOnce({ home, ledgerPath, poolParent });

    expect([plan.retained.unrecorded, outcome.preparationsRemoved]).toEqual([1, 0]);
    expect(existsSync(aside)).toBe(true);
  });

  it("refuses a preparations directory that is a link, removing nothing", () => {
    const { home, poolParent } = world();
    const real = scratchDir({ prefix: "sw-reap-linked-" });
    mkdirSync(join(preparationsDirectory({ home }), ".."), { recursive: true });
    symlinkSync(real, preparationsDirectory({ home }));

    const scan = scanDescriptionReviewReapFacts({ home, poolParent });

    expect(unwrapErr(scan).code).toBe("REAP_SCAN_FAILED");
    expect(unwrapErr(scan).message).toContain("is not a directory (a link is never followed)");
  });
});

describe("renameSizeAndRemove", () => {
  it("names no aside path when the rename itself fails, since nothing moved", () => {
    const preparations = scratchDir({ prefix: "sw-reap-aside-" });

    const removed = renameSizeAndRemove({
      afterAside: undefined,
      directory: join(preparations, "absent"),
      poolRoot: join(preparations, "no-pool"),
      preparationId: "absent",
      preparations,
    });

    expect(unwrapErr(removed).code).toBe("REAP_PREPARATION_REMOVE_FAILED");
    expect(unwrapErr(removed).message).toContain("preparation absent could not be removed (ENOENT");
  });

  it("removes a renamed preparation whose pool stays absent, returning the aside path it went from", () => {
    const preparations = scratchDir({ prefix: "sw-reap-aside-" });
    const directory = join(preparations, "spent");
    mkdirSync(directory);
    writeFileSync(join(directory, "record.json"), "{}\n");

    const removed = unwrap(
      renameSizeAndRemove({
        afterAside: undefined,
        directory,
        poolRoot: join(preparations, "no-pool"),
        preparationId: "spent",
        preparations,
      }),
    );

    expect(basename(removed.trash).startsWith(".trash-")).toBe(true);
    expect([existsSync(directory), existsSync(removed.trash), removed.bytes > 0]).toStrictEqual([false, false, true]);
  });
});
