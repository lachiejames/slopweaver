/**
 * Synthetic homes for the description-review reap's tests: a preparation holding a real committed packet repository,
 * a receipt over it in either schema, and a real snapshot pool leased against it. Everything is minted under the
 * per-file temp root and removed by {@link releaseReapFixtures}, which each test file calls in its `afterEach`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect } from "vitest";

import type { TreeSnapshot } from "../codex/snapshot.js";
import { acquirePooledSnapshot } from "../codex/snapshotPool.js";
import { readReclaimLedger } from "../home/reclaim/journalStore.js";
import { unwrap } from "../lib/result.js";
import { changeDigestOf, type TreeDeltaEntry } from "../outbound/github/descriptionChangeDigest.js";
import {
  buildDescriptionManifest,
  descriptionReceiptOf,
  manifestSha256Of,
} from "../outbound/github/descriptionReview.js";
import {
  type DescriptionReviewReapPlan,
  decideDescriptionReviewReap,
} from "../outbound/github/descriptionReviewReap.js";
import { expectedPoolRoot, scanDescriptionReviewReapFacts } from "../outbound/github/descriptionReviewReapScan.js";
import {
  applyDescriptionReviewReapPlan,
  type DescriptionReviewReapOutcome,
} from "../outbound/github/descriptionReviewReapStore.js";
import {
  PACKET_REPO_DIRNAME,
  preparationsDirectory,
  writePreparationRecord,
  writeReceiptOnce,
} from "../outbound/github/descriptionReviewStore.js";
import type {
  DescriptionReviewPreparation,
  DescriptionReviewReceipt,
} from "../outbound/github/descriptionReviewTypes.js";
import { stateHomePaths } from "../stateHome.js";
import { gitInTemp } from "./tempGitRepo.js";

const minted: string[] = [];
const held: TreeSnapshot[] = [];

/** Release every pool lease a test held and remove every directory it minted. */
export function releaseReapFixtures(): void {
  for (const snapshot of held.splice(0)) {
    snapshot.release();
  }
  for (const dir of minted.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
}

/**
 * A directory {@link releaseReapFixtures} removes.
 *
 * @param prefix the temp directory's name prefix
 * @returns the directory
 */
export function reapScratchDir({ prefix }: { prefix: string }): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  minted.push(dir);
  return dir;
}

/** The tree delta every fixture packet's manifest digests. */
const DELTA: readonly TreeDeltaEntry[] = [
  {
    newBlob: "e".repeat(40),
    newMode: "100644",
    oldBlob: "f".repeat(40),
    oldMode: "100644",
    path: "src/widgets/connect.ts",
    status: "M",
  },
];

const SESSION = { host: "claude-code" as const, id: "a0000006-0000-4000-8000-000000000007" };

/**
 * One synthetic home with a pool parent beside it.
 *
 * @returns the home, the pool parent, and the reclaim ledger path inside the home
 */
export function reapWorld(): { home: string; poolParent: string; ledgerPath: string } {
  const home = reapScratchDir({ prefix: "sw-reap-home-" });
  return {
    home,
    ledgerPath: stateHomePaths({ home }).homeReclaimLedgerJsonl,
    poolParent: reapScratchDir({ prefix: "sw-reap-pool-" }),
  };
}

/**
 * A preparation directory holding a committed packet repository and the record naming its head.
 *
 * @param home the synthetic home the preparation is written under
 * @param preparationId the preparation directory's name
 * @returns the record written, and the packet repository's root
 */
export function writeReapPreparation({ home, preparationId }: { home: string; preparationId: string }): {
  preparation: DescriptionReviewPreparation;
  repoRoot: string;
} {
  const repoRoot = join(preparationsDirectory({ home }), preparationId, PACKET_REPO_DIRNAME);
  mkdirSync(repoRoot, { recursive: true });
  const run = (...args: string[]): string => gitInTemp({ args, cwd: repoRoot });
  run("init", "-q");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test");
  writeFileSync(join(repoRoot, "body.md"), `a description for ${preparationId}\n`);
  run("add", "-A");
  run("commit", "-qm", "packet");
  const manifest = buildDescriptionManifest({
    baseBranch: "main",
    body: `The body of ${preparationId}.`,
    changeDigest: changeDigestOf({ entries: DELTA }),
    comments: [],
    existingComments: [],
    images: [],
    repository: "acme/widgets",
    rulesSha256: "r".repeat(64),
    title: `fix(widgets): ${preparationId}`,
  });
  const preparation: DescriptionReviewPreparation = {
    baseSha: "1".repeat(40),
    createdAtIso: "2026-11-28T01:00:00.000Z",
    headBranch: "fix-the-widget",
    headSha: run("rev-parse", "HEAD").trim(),
    historicalReviewThreadIds: [],
    manifest,
    manifestSha256: manifestSha256Of({ manifest }),
    preparationId,
    preparedBy: SESSION,
    schemaVersion: 11,
  };
  writePreparationRecord({ directory: join(preparationsDirectory({ home }), preparationId), preparation });
  return { preparation, repoRoot };
}

/**
 * A schema-5 receipt over a preparation, carrying the delta and the comments its reviewer read.
 *
 * @param verdict what the reviewer concluded
 * @returns the receipt
 */
export function selfContainedReapReceipt({
  preparation,
  verdict,
}: {
  preparation: DescriptionReviewPreparation;
  verdict: "CLEAN" | "BROKEN";
}): DescriptionReviewReceipt {
  return descriptionReceiptOf({
    candidate: {
      baseSha: preparation.baseSha,
      completedAtIso: "2026-11-28T01:05:00.000Z",
      diffSha256: "d".repeat(64),
      evidence: "title ok",
      headSha: preparation.headSha,
      id: `pass-${preparation.preparationId}`,
      pass: "r1",
      property: { id: "p", statement: "s" },
      repoRoot: "/unused",
      reviewer: "codex",
      summary: "a summary",
      verdict,
    },
    preparation,
    receiptId: `receipt-${preparation.preparationId}`,
    recordedAtIso: "2026-11-28T01:06:00.000Z",
    recordedBy: SESSION,
    reviewedExistingComments: [],
    reviewedTreeDelta: DELTA,
  });
}

/**
 * The same receipt as schema 2 wrote it, before receipts carried their thread history or delta.
 *
 * @param receipt the schema-5 receipt to rewrite
 * @returns the schema-2 receipt, which reads its packet to carry
 */
export function packetReapReceipt({ receipt }: { receipt: DescriptionReviewReceipt }): DescriptionReviewReceipt {
  return {
    manifest: receipt.manifest,
    manifestSha256: receipt.manifestSha256,
    preparationId: receipt.preparationId,
    preparedBy: receipt.preparedBy,
    receiptId: receipt.receiptId,
    recordedAtIso: receipt.recordedAtIso,
    recordedBy: receipt.recordedBy,
    reviewId: receipt.reviewId,
    reviewer: receipt.reviewer,
    schemaVersion: 2,
    summary: receipt.summary,
    verdict: receipt.verdict,
  };
}

/** Store a receipt, failing the test when the store refuses it. */
export function storeReapReceipt({ home, receipt }: { home: string; receipt: DescriptionReviewReceipt }): void {
  expect(writeReceiptOnce({ home, receipt }).isOk()).toBe(true);
}

/**
 * Lease one slot of a packet's pool, released at once unless `keep` holds it until the test ends.
 *
 * @param keep hold the lease, as a live review would
 * @returns the pool root
 */
export function leaseReapPool({
  poolParent,
  repoRoot,
  keep,
}: {
  poolParent: string;
  repoRoot: string;
  keep: boolean;
}): string {
  const snapshot = unwrap(acquirePooledSnapshot({ poolParent, repoRoot }));
  const poolRoot = snapshot.poolRoot!;
  if (keep) {
    held.push(snapshot);
  } else {
    snapshot.release();
  }
  return poolRoot;
}

/**
 * Every reclaim-ledger row's root and class, in order.
 *
 * @returns one `root/takes` string per row
 */
export function reapLedgerClasses({ ledgerPath }: { ledgerPath: string }): readonly string[] {
  return unwrap(readReclaimLedger({ path: ledgerPath })).map((row) => `${row.root}/${row.takes}`);
}

/**
 * The fixed instant every reap a test runs journals its rows at.
 *
 * @returns that instant as an ISO string
 */
export const REAP_NOW = (): string => "2026-11-29T00:00:00.000Z";

/**
 * Scan, decide and apply once over a synthetic home.
 *
 * @returns the plan the scan decided and what apply did with it
 */
export function scanAndReapOnce({
  home,
  ledgerPath,
  poolParent,
}: {
  home: string;
  ledgerPath: string;
  poolParent: string;
}): { outcome: DescriptionReviewReapOutcome; plan: DescriptionReviewReapPlan } {
  const scan = unwrap(scanDescriptionReviewReapFacts({ home, poolParent }));
  const plan = unwrap(decideDescriptionReviewReap({ facts: scan.facts }));
  const outcome = applyDescriptionReviewReapPlan({
    home,
    ledgerPath,
    nowIso: REAP_NOW,
    plan,
    poolParent,
    preparationsRoot: scan.preparationsRoot,
    session: "test",
  });
  return { outcome, plan };
}

/**
 * Scan, decide and apply once, running `afterAside` the instant each preparation is renamed aside.
 *
 * @param afterAside called with the preparation's own path, the pool root keyed to it and its aside path
 * @returns the plan the scan decided and what apply did with it
 */
export function scanAndReapAside({
  afterAside,
  home,
  ledgerPath,
  poolParent,
}: {
  afterAside: (args: { directory: string; poolRoot: string; trash: string }) => void;
  home: string;
  ledgerPath: string;
  poolParent: string;
}): { outcome: DescriptionReviewReapOutcome; plan: DescriptionReviewReapPlan } {
  const scan = unwrap(scanDescriptionReviewReapFacts({ home, poolParent }));
  const plan = unwrap(decideDescriptionReviewReap({ facts: scan.facts }));
  const preparationsRoot = scan.preparationsRoot!;
  const outcome = applyDescriptionReviewReapPlan({
    afterAside: ({ directory, trash }) => {
      afterAside({
        directory,
        poolRoot: expectedPoolRoot({ poolParent, preparationId: basename(directory), preparationsRoot }),
        trash,
      });
    },
    home,
    ledgerPath,
    nowIso: REAP_NOW,
    plan,
    poolParent,
    preparationsRoot,
    session: "test",
  });
  return { outcome, plan };
}
