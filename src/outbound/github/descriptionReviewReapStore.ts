/**
 * The removing half of `./descriptionReviewReap.ts`'s effectful edge: carry a plan out — every pool first, then every
 * spent preparation whose pool is gone. `./descriptionReviewReapScan.ts` reads the facts the plan is decided over.
 *
 * ## What apply re-proves before each removal
 *
 * The plan is not the authority. A pool goes through `../../codex/snapshotPoolReclaim.ts`, which claims every slot
 * itself, so a review that started since the scan keeps its pool, and reads the pool's identity file again under
 * those claims. A preparation goes only when its packet's pool is absent at that moment, no tree is registered
 * against its packet (`./descriptionReviewReapTrees.ts`), and its record and receipt still read as spent; then
 * `./descriptionReviewReapAside.ts` renames it aside and removes it, and this module
 * witnesses both names gone and journals it in the home's reclaim ledger. A unit that no longer qualifies is counted
 * as moved since the report, never removed.
 */
import { join } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { type PoolReclaimed, type PoolRepository, reclaimSnapshotPool } from "../../codex/snapshotPoolReclaim.js";
import type { SnapshotPoolReclaimError } from "../../codex/snapshotPoolReclaimErrors.js";
import { appendReclaimRow } from "../../home/reclaim/journalStore.js";
import {
  type DescriptionReviewReapPlan,
  decideDescriptionReviewReap,
  decidePreparationReap,
  type PreparationToTake,
} from "./descriptionReviewReap.js";
import { type AfterAside, renameSizeAndRemove } from "./descriptionReviewReapAside.js";
import { type DescriptionReviewReapError, DescriptionReviewReapErrors } from "./descriptionReviewReapErrors.js";
import { expectedPoolRoot, lstatIfThere, scanDescriptionReviewReapFacts } from "./descriptionReviewReapScan.js";
import { anyTreeRegistered } from "./descriptionReviewReapTrees.js";
import {
  PACKET_REPO_DIRNAME,
  preparationsDirectory,
  readPreparationRecord,
  readReceipt,
} from "./descriptionReviewStore.js";

/** The ledger's root and class for a removed preparation, distinct from every `home reclaim` root. */
const LEDGER_ROOT = "pr-description-reviews";
const LEDGER_TAKES = "spent-preparation";

/** What an apply did, counted, with every failure it met. */
export interface DescriptionReviewReapOutcome {
  readonly poolsRemoved: number;
  readonly preparationsRemoved: number;
  readonly freedBytes: number;
  /** Units the plan named that no longer qualified when their turn came: a live holder, a new pool, a moved record. */
  readonly movedSinceReport: number;
  /**
   * Why each unit a removal step itself found moved was kept, each a code and message: a pool a review took since the
   * count, a pool or tree that appeared after a preparation's rename. A unit kept by the re-check before any removal
   * step started is counted in `movedSinceReport` alone.
   */
  readonly movedReasons: readonly { readonly code: string; readonly message: string }[];
  /** Failures of the removal machinery itself, each a code and message. */
  readonly failures: readonly { readonly code: string; readonly message: string }[];
}

/** A pool's removal failure that means the pool changed since the report, rather than that removal broke. */
const MOVED_POOL_CODES: ReadonlySet<SnapshotPoolReclaimError["code"]> = new Set([
  "POOL_IDENTITY_CHANGED",
  "POOL_SLOT_HELD",
  "POOL_UNEXPECTED_ENTRY",
  "POOL_REPOSITORY_REAPPEARED",
]);

/** A preparation's removal failure that means a reader appeared after the rename, so it was put back. */
const MOVED_PREPARATION_CODES: ReadonlySet<DescriptionReviewReapError["code"]> = new Set([
  "REAP_POOL_APPEARED",
  "REAP_TREE_REGISTERED",
]);

/** The pool removal an apply runs; production passes `reclaimSnapshotPool`. */
export type ReapPoolRemover = (args: {
  identity: string;
  poolRoot: string;
  repository: PoolRepository;
  ledgerPath: string;
  nowIso: () => string;
  session: string;
}) => Result<PoolReclaimed, SnapshotPoolReclaimError>;

/** The ledger, clock and session every removal in one apply is journalled with. */
interface ReapJournal {
  readonly ledgerPath: string;
  readonly nowIso: () => string;
  readonly session: string;
}

/** A running tally an apply's two halves add into. */
interface ReapTally {
  failures: { code: string; message: string }[];
  freedBytes: number;
  movedReasons: { code: string; message: string }[];
  movedSinceReport: number;
  poolsRemoved: number;
  preparationsRemoved: number;
}

/** Whether a planned preparation still reads as spent, with its own record and the receipt naming it. */
function stillSpent({ home, preparation }: { home: string; preparation: PreparationToTake }): boolean {
  const record = readPreparationRecord({ home, preparationId: preparation.preparationId });
  if (record.isErr() || record.value?.manifestSha256 !== preparation.manifestSha256) {
    return false;
  }
  const receipt = readReceipt({ home, manifestSha256: preparation.manifestSha256 });
  if (receipt.isErr() || receipt.value?.preparationId !== preparation.preparationId) {
    return false;
  }
  return decidePreparationReap({ receipt: receipt.value }).kind === "take";
}

/** Rename one preparation aside, remove it, witness both names gone, and journal it; the bytes it freed. */
function removePreparation({
  afterAside,
  home,
  journal,
  poolRoot,
  preparationId,
}: {
  afterAside: AfterAside | undefined;
  home: string;
  journal: ReapJournal;
  poolRoot: string;
  preparationId: string;
}): Result<number, DescriptionReviewReapError> {
  const preparations = preparationsDirectory({ home });
  const directory = join(preparations, preparationId);
  const removed = renameSizeAndRemove({ afterAside, directory, poolRoot, preparationId, preparations });
  if (removed.isErr()) {
    return err(removed.error);
  }
  const { bytes, trash } = removed.value;
  if (lstatIfThere({ path: directory }) !== undefined || lstatIfThere({ path: trash }) !== undefined) {
    const detail = `the preparation directory, or its renamed copy at ${trash}, is still there`;
    return err(DescriptionReviewReapErrors.witnessFailed({ detail, preparationId }));
  }
  const journalled = appendReclaimRow({
    path: journal.ledgerPath,
    row: {
      atIso: journal.nowIso(),
      freedBytes: bytes,
      removedEntries: 1,
      root: LEDGER_ROOT,
      session: journal.session,
      takes: LEDGER_TAKES,
      witnessHeld: true,
    },
  });
  if (journalled.isErr()) {
    return err(DescriptionReviewReapErrors.ledgerFailed({ detail: journalled.error.message, preparationId }));
  }
  return ok(bytes);
}

/** Remove every planned pool, each under its own slot claims, into the tally. */
function applyPools({
  journal,
  plan,
  removePool,
  tally,
}: {
  journal: ReapJournal;
  plan: DescriptionReviewReapPlan;
  removePool: ReapPoolRemover;
  tally: ReapTally;
}): void {
  for (const pool of plan.poolsToTake) {
    const { commonGitDir, poolRoot, repository } = pool;
    const removed = removePool({ ...journal, identity: commonGitDir, poolRoot, repository });
    if (removed.isOk()) {
      tally.poolsRemoved += 1;
      tally.freedBytes += removed.value.freedBytes;
    } else if (MOVED_POOL_CODES.has(removed.error.code)) {
      tally.movedSinceReport += 1;
      tally.movedReasons.push({ code: removed.error.code, message: removed.error.message });
    } else {
      tally.failures.push({ code: removed.error.code, message: removed.error.message });
    }
  }
}

/** Remove every planned preparation whose pool is absent and which still reads as spent, into the tally. */
function applyPreparations({
  afterAside,
  home,
  journal,
  plan,
  poolParent,
  preparationsRoot,
  tally,
}: {
  afterAside: AfterAside | undefined;
  home: string;
  journal: ReapJournal;
  plan: DescriptionReviewReapPlan;
  poolParent: string;
  preparationsRoot: string;
  tally: ReapTally;
}): void {
  for (const preparation of plan.preparationsToTake) {
    const { preparationId } = preparation;
    const poolRoot = expectedPoolRoot({ poolParent, preparationId, preparationsRoot });
    const repoRoot = join(preparationsDirectory({ home }), preparationId, PACKET_REPO_DIRNAME);
    const held = lstatIfThere({ path: poolRoot }) !== undefined || anyTreeRegistered({ repoRoot });
    if (held || !stillSpent({ home, preparation })) {
      tally.movedSinceReport += 1;
      continue;
    }
    const removed = removePreparation({ afterAside, home, journal, poolRoot, preparationId });
    if (removed.isErr() && MOVED_PREPARATION_CODES.has(removed.error.code)) {
      tally.movedSinceReport += 1;
      tally.movedReasons.push({ code: removed.error.code, message: removed.error.message });
      continue;
    }
    if (removed.isErr()) {
      tally.failures.push({ code: removed.error.code, message: removed.error.message });
      continue;
    }
    tally.preparationsRemoved += 1;
    tally.freedBytes += removed.value;
  }
}

/**
 * Release one preparation the moment its receipt is stored: the same scan, plan and apply as `github pr review-reap`,
 * narrowed to that preparation and the one pool its packet keys to. A pool a live review holds keeps both, and a
 * later reap takes them.
 *
 * @param home the state home the receipt was stored in
 * @param poolParent the directory the pools directory sits under; production passes `tmpdir()`
 * @param preparationId the preparation the stored receipt names
 * @param ledgerPath the reclaim ledger each removal is journalled into
 * @param nowIso the clock each ledger row is stamped with
 * @param session who released it, for each ledger row
 * @returns what was removed, or why the scan or plan was refused with nothing removed
 */
export function releaseRecordedPreparation({
  home,
  poolParent,
  preparationId,
  ledgerPath,
  nowIso,
  session,
}: {
  home: string;
  poolParent: string;
  preparationId: string;
  ledgerPath: string;
  nowIso: () => string;
  session: string;
}): Result<DescriptionReviewReapOutcome, DescriptionReviewReapError> {
  const scan = scanDescriptionReviewReapFacts({ home, only: preparationId, poolParent });
  if (scan.isErr()) {
    return err(scan.error);
  }
  const plan = decideDescriptionReviewReap({ facts: scan.value.facts });
  if (plan.isErr()) {
    return err(plan.error);
  }
  const { preparationsRoot } = scan.value;
  return ok(
    applyDescriptionReviewReapPlan({
      home,
      ledgerPath,
      nowIso,
      plan: plan.value,
      poolParent,
      preparationsRoot,
      session,
    }),
  );
}

/**
 * Carry a plan out: every pool first, then every spent preparation whose packet's pool is absent at its turn.
 *
 * @param home the state home the plan was decided over
 * @param poolParent the directory the pools directory sits under, the same one the scan read
 * @param preparationsRoot the real preparations path the scan judged identities against
 * @param plan the plan `decideDescriptionReviewReap` returned over the scan
 * @param ledgerPath the reclaim ledger every removal is journalled into
 * @param nowIso the clock each ledger row is stamped with
 * @param session who ran it, for each ledger row
 * @param removePool the pool removal; production passes `reclaimSnapshotPool`
 * @param afterAside run after each preparation is renamed aside and sized, so a test can move the world at that
 *   instant; production passes none
 * @returns what was removed, what moved since the report, and every failure met
 */
export function applyDescriptionReviewReapPlan({
  home,
  poolParent,
  preparationsRoot,
  plan,
  ledgerPath,
  nowIso,
  session,
  removePool = reclaimSnapshotPool,
  afterAside,
}: {
  home: string;
  poolParent: string;
  preparationsRoot: string | undefined;
  plan: DescriptionReviewReapPlan;
  ledgerPath: string;
  nowIso: () => string;
  session: string;
  removePool?: ReapPoolRemover;
  afterAside?: AfterAside;
}): DescriptionReviewReapOutcome {
  const tally: ReapTally = {
    failures: [],
    freedBytes: 0,
    movedReasons: [],
    movedSinceReport: 0,
    poolsRemoved: 0,
    preparationsRemoved: 0,
  };
  const journal: ReapJournal = { ledgerPath, nowIso, session };
  applyPools({ journal, plan, removePool, tally });
  if (preparationsRoot === undefined) {
    // No preparations directory: nothing the plan named is still there to remove.
    tally.movedSinceReport += plan.preparationsToTake.length;
  } else {
    applyPreparations({ afterAside, home, journal, plan, poolParent, preparationsRoot, tally });
  }
  return tally;
}
