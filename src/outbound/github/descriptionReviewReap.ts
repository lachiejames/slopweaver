/**
 * Which description-review preparations are spent, and which snapshot pools their packets minted may go — pure.
 * `github pr review-reap` reports this plan and, with `--apply`, carries it out; `github pr review-record` releases
 * the one packet it just recorded through the same plan. Neither rebuilds a rule of its own.
 *
 * ## A preparation is spent once nothing can read it again
 *
 * Every criterion is a recorded fact, never an age. A preparation whose record cannot be read is kept, and the rest
 * are still decided: a reader that stopped at one would never decide any. A preparation with no receipt is kept: a
 * Codex pass that ended FATAL or NO_VERDICT records nothing, and `codex review-fallback --after-refusal` still reads
 * that packet, so no receipt is indistinguishable from a review still to come. A schema-4 receipt stores the reviewed tree delta itself,
 * so once it exists the packet has no reader, CLEAN or BROKEN. An earlier CLEAN receipt is kept, because carrying it
 * over an immaterial change still reads its packet's `change/delta.txt`; an earlier BROKEN one is spent, because
 * nothing carries a BROKEN review.
 *
 * ## A pool is this home's packet pool only when its identity says so
 *
 * A pool's `common-dir` file names the repository it was keyed for. It is a packet pool of THIS home only when that
 * path is exactly `<this home's real preparations directory>/<one segment>/repo/.git` and the pool directory is named
 * by that path's key. An ordinary repository's pool, which its next pass reuses, never passes, and nor does a
 * packet-shaped path under another home. A pool whose repository is still there is taken only when that repository
 * is the packet its preparation recorded; one whose repository is gone needs no git to deregister from.
 *
 * Any slot whose holder is live or unproven, or any entry at the pool root the pool does not write, keeps the whole
 * pool — and a spent preparation whose pool is kept is kept with it, so a later run can still deregister the slots
 * through its repository. The plan is never the authority to delete: the removal claims every slot itself.
 *
 * ## A spent preparation goes only when no tree is registered against its packet
 *
 * A review reads a tree its packet repository registered, and only some of those sit in a pool this run can see
 * (`./descriptionReviewReapTrees.ts` says which do not). So a spent preparation is kept while any tree registered
 * against its packet is there outside every pool the plan takes, or while a registration cannot be read. A slot's
 * tree inside a taken pool does not keep it, since that pool's removal deregisters it first.
 */
import { basename, join } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import type { RemovalSlotState } from "../../codex/snapshotLease.js";
import type { PoolRepository } from "../../codex/snapshotPoolReclaim.js";
import { worktreePathKey } from "../../worktree/location.js";
import { snapshotPoolKey } from "../../worktree/snapshotPoolPath.js";
import { type DescriptionReviewReapError, DescriptionReviewReapErrors } from "./descriptionReviewReapErrors.js";
import type { RegisteredTrees } from "./descriptionReviewReapTrees.js";
import { PACKET_REPO_DIRNAME } from "./descriptionReviewStore.js";
import type { DescriptionReviewReceipt } from "./descriptionReviewTypes.js";

/**
 * Whether one preparation may go, and the recorded fact that decides it. A packet receipt is a schema-2 or schema-3
 * one, which stores no delta and so reads its packet to carry.
 */
export type PreparationReapDecision =
  | { readonly kind: "take"; readonly reason: "self-contained-receipt" | "broken-packet-receipt" }
  | { readonly kind: "keep"; readonly reason: "no-receipt" | "clean-packet-receipt" };

/**
 * Decide whether a preparation is spent from the one receipt that names it.
 *
 * @param receipt the receipt naming this preparation, or `undefined` when none does
 * @returns take, when no reader is left; keep, with which reader may still come
 */
export function decidePreparationReap({
  receipt,
}: {
  receipt: DescriptionReviewReceipt | undefined;
}): PreparationReapDecision {
  if (receipt === undefined) {
    return { kind: "keep", reason: "no-receipt" };
  }
  if (
    receipt.schemaVersion === 4 ||
    receipt.schemaVersion === 5 ||
    receipt.schemaVersion === 6 ||
    receipt.schemaVersion === 7 ||
    receipt.schemaVersion === 8
  ) {
    return { kind: "take", reason: "self-contained-receipt" };
  }
  if (receipt.verdict === "BROKEN") {
    return { kind: "take", reason: "broken-packet-receipt" };
  }
  return { kind: "keep", reason: "clean-packet-receipt" };
}

/** Whether a pool's identity names a packet of this home, and which. */
export type PacketPoolIdentityDecision =
  | {
      readonly kind: "packet";
      readonly preparationId: string;
      readonly commonGitDir: string;
      readonly repoRoot: string;
    }
  | { readonly kind: "not-packet"; readonly reason: "other-home" | "wrong-shape" | "wrong-key" };

/**
 * Decide whether a pool's identity names a packet repository of this home. Exact strings, never canonicalised: the
 * pool wrote a real path, and any other spelling of one is not the path it wrote.
 *
 * @param commonGitDir the pool's `common-dir` file, exactly as written
 * @param poolRoot the pool directory the identity was read from
 * @param preparationsRoot this home's preparations directory, as a real path
 * @returns the packet it names, or why it names none of this home's
 */
export function decidePacketPoolIdentity({
  commonGitDir,
  poolRoot,
  preparationsRoot,
}: {
  commonGitDir: string;
  poolRoot: string;
  preparationsRoot: string;
}): PacketPoolIdentityDecision {
  const prefix = `${preparationsRoot}/`;
  if (!commonGitDir.startsWith(prefix)) {
    return { kind: "not-packet", reason: "other-home" };
  }
  const segments = commonGitDir.slice(prefix.length).split("/");
  const preparationId = segments[0]!;
  const oneSegment = preparationId !== "" && preparationId !== "." && preparationId !== "..";
  if (segments.length !== 3 || !oneSegment || segments[1] !== PACKET_REPO_DIRNAME || segments[2] !== ".git") {
    return { kind: "not-packet", reason: "wrong-shape" };
  }
  if (basename(poolRoot) !== snapshotPoolKey({ commonGitDir })) {
    return { kind: "not-packet", reason: "wrong-key" };
  }
  return {
    commonGitDir,
    kind: "packet",
    preparationId,
    repoRoot: join(preparationsRoot, preparationId, PACKET_REPO_DIRNAME),
  };
}

/** One preparation directory as the scan read it. */
export type PreparationReapFact =
  | {
      readonly kind: "recorded";
      readonly preparationId: string;
      readonly manifestSha256: string;
      /** Every tree registered against its packet repository that is still there, or why they could not be read. */
      readonly registeredTrees: RegisteredTrees;
    }
  /** No record yet: a `review-prepare` still writing it, which no receipt can name. */
  | { readonly kind: "unrecorded"; readonly preparationId: string }
  /**
   * A record no schema this domain reads accepts (a schema-1 one, written before comments were bound), or a path
   * that is not a plain directory and file. Nothing records against or carries from it, and it is kept regardless.
   */
  | { readonly kind: "unreadable"; readonly preparationId: string };

/** One pool directory as the scan read it. */
export type PoolReapFact =
  | {
      readonly kind: "not-packet";
      readonly poolRoot: string;
      readonly reason: "other-home" | "wrong-shape" | "wrong-key" | "no-identity";
    }
  | {
      readonly kind: "packet";
      readonly poolRoot: string;
      readonly preparationId: string;
      readonly commonGitDir: string;
      readonly repoRoot: string;
      /**
       * Gone when nothing is at the common git dir; present with whether that repository is the packet its
       * preparation recorded, at the head commit that preparation wrote.
       */
      readonly repository: { readonly kind: "gone" } | { readonly kind: "present"; readonly proven: boolean };
      /** What each slot index would meet, in index order. */
      readonly slots: readonly RemovalSlotState[];
      /** Entries at the pool root the pool does not write. */
      readonly unexpectedEntries: readonly string[];
    };

/** Everything the plan is decided over, read before anything is removed. */
export interface DescriptionReviewReapFacts {
  readonly preparations: readonly PreparationReapFact[];
  readonly receipts: readonly DescriptionReviewReceipt[];
  readonly pools: readonly PoolReapFact[];
}

/**
 * A pool the plan removes, and the repository its slots are deregistered against.
 *
 * @internal an element of {@link DescriptionReviewReapPlan.poolsToTake}, never imported by name.
 */
export interface PoolToTake {
  /** The identity the pool was judged by, which the removal reads again under every slot's lease. */
  readonly commonGitDir: string;
  readonly poolRoot: string;
  readonly preparationId: string;
  readonly repository: PoolRepository;
}

/** A preparation the plan removes once its pool, if it has one, is gone. */
export interface PreparationToTake {
  readonly preparationId: string;
  readonly manifestSha256: string;
  readonly reason: "self-contained-receipt" | "broken-packet-receipt";
}

/**
 * What the plan keeps, counted by why.
 *
 * @internal a field of the exported plan, never imported by name.
 */
export interface ReapRetained {
  readonly noReceipt: number;
  readonly cleanPacketReceipt: number;
  readonly unrecorded: number;
  /** A preparation whose record no schema this domain reads accepts. */
  readonly unreadable: number;
  /** Spent, but kept because its pool is. */
  readonly heldByPool: number;
  /** Spent, but kept because a tree outside every taken pool is registered against it, or a registration is unknown. */
  readonly heldByTree: number;
  readonly liveOrUnknownPool: number;
  /** A pool whose repository is there but is not the packet its preparation recorded. */
  readonly unprovenPool: number;
  readonly ineligiblePool: number;
}

/** The one plan a report prints and an apply carries out. */
export interface DescriptionReviewReapPlan {
  readonly poolsToTake: readonly PoolToTake[];
  readonly preparationsToTake: readonly PreparationToTake[];
  readonly retained: ReapRetained;
}

/** The one receipt naming a preparation, or the mismatch that leaves its owner unknown. */
function receiptFor({
  preparation,
  receipts,
}: {
  preparation: PreparationReapFact;
  receipts: readonly DescriptionReviewReceipt[];
}): Result<DescriptionReviewReceipt | undefined, DescriptionReviewReapError> {
  if (preparation.kind === "unreadable") {
    return ok(undefined);
  }
  const naming = receipts.filter((receipt) => receipt.preparationId === preparation.preparationId);
  const { preparationId } = preparation;
  if (naming.length > 1) {
    const detail = `is named by ${String(naming.length)} receipts, so which review owns it is not known`;
    return err(DescriptionReviewReapErrors.receiptMismatch({ detail, preparationId }));
  }
  const receipt = naming[0];
  if (receipt === undefined) {
    return ok(undefined);
  }
  if (preparation.kind === "unrecorded") {
    const detail = `has no record, yet receipt ${receipt.receiptId} names it`;
    return err(DescriptionReviewReapErrors.receiptMismatch({ detail, preparationId }));
  }
  if (receipt.manifestSha256 !== preparation.manifestSha256) {
    const detail = `is not the packet receipt ${receipt.receiptId} reviewed`;
    return err(DescriptionReviewReapErrors.receiptMismatch({ detail, preparationId }));
  }
  return ok(receipt);
}

/** Why a packet pool is kept, or the repository its removal runs against. */
function poolReadiness({
  pool,
}: {
  pool: Extract<PoolReapFact, { kind: "packet" }>;
}):
  | { readonly kind: "keep"; readonly why: "live-or-unknown" | "unproven" }
  | { readonly kind: "take"; readonly take: PoolToTake } {
  if (pool.unexpectedEntries.length > 0 || pool.slots.some((slot) => slot.kind === "blocked")) {
    return { kind: "keep", why: "live-or-unknown" };
  }
  const { commonGitDir, poolRoot, preparationId } = pool;
  if (pool.repository.kind === "gone") {
    return {
      kind: "take",
      take: { commonGitDir, poolRoot, preparationId, repository: { commonGitDir, kind: "gone" } },
    };
  }
  if (!pool.repository.proven) {
    return { kind: "keep", why: "unproven" };
  }
  const repository: PoolRepository = { kind: "present", repoRoot: pool.repoRoot };
  return { kind: "take", take: { commonGitDir, poolRoot, preparationId, repository } };
}

/** Every pool the plan takes, the preparations whose pool is kept, and the kept pools counted by why. */
function decidePools({ pools }: { pools: readonly PoolReapFact[] }): {
  readonly poolsToTake: readonly PoolToTake[];
  readonly keptPools: ReadonlySet<string>;
  readonly retained: Pick<ReapRetained, "ineligiblePool" | "liveOrUnknownPool" | "unprovenPool">;
} {
  const poolsToTake: PoolToTake[] = [];
  const keptPools = new Set<string>();
  const retained = { ineligiblePool: 0, liveOrUnknownPool: 0, unprovenPool: 0 };
  for (const pool of pools) {
    if (pool.kind === "not-packet") {
      retained.ineligiblePool += 1;
      continue;
    }
    const readiness = poolReadiness({ pool });
    if (readiness.kind === "take") {
      poolsToTake.push(readiness.take);
      continue;
    }
    keptPools.add(pool.preparationId);
    retained.liveOrUnknownPool += Number(readiness.why === "live-or-unknown");
    retained.unprovenPool += Number(readiness.why === "unproven");
  }
  return { keptPools, poolsToTake, retained };
}

/**
 * The registered trees no taken pool holds — pure. A slot's tree sits under its pool root and goes with that pool,
 * so only a tree elsewhere still reads the packet. Paths compare by `worktreePathKey`, which reads `/private/var`
 * and `/var` as one, since git records a tree by its real path and a pool root is spelled from the temp folder.
 *
 * @param poolRoots the pool roots the plan takes for this preparation
 * @param trees the trees registered against its packet that are still there
 * @returns the trees under none of those pool roots
 */
export function treesOutsidePools({
  poolRoots,
  trees,
}: {
  poolRoots: readonly string[];
  trees: readonly string[];
}): readonly string[] {
  const roots = poolRoots.map((poolRoot) => `${worktreePathKey({ path: poolRoot })}/`);
  return trees.filter((tree) => !roots.some((root) => worktreePathKey({ path: tree }).startsWith(root)));
}

/** What one preparation comes to: taken, or kept under one of the plan's counts. */
function preparationOutcome({
  keptPools,
  poolsToTake,
  preparation,
  receipt,
}: {
  keptPools: ReadonlySet<string>;
  poolsToTake: readonly PoolToTake[];
  preparation: PreparationReapFact;
  receipt: DescriptionReviewReceipt | undefined;
}):
  | { readonly kind: "take"; readonly take: PreparationToTake }
  | {
      readonly kind: "keep";
      readonly count: "unrecorded" | "unreadable" | "noReceipt" | "cleanPacketReceipt" | "heldByPool" | "heldByTree";
    } {
  if (preparation.kind !== "recorded") {
    return { count: preparation.kind, kind: "keep" };
  }
  const decision = decidePreparationReap({ receipt });
  if (decision.kind === "keep") {
    return { count: decision.reason === "no-receipt" ? "noReceipt" : "cleanPacketReceipt", kind: "keep" };
  }
  const { manifestSha256, preparationId, registeredTrees } = preparation;
  if (keptPools.has(preparationId)) {
    return { count: "heldByPool", kind: "keep" };
  }
  if (registeredTrees.kind === "unreadable") {
    return { count: "heldByTree", kind: "keep" };
  }
  const poolRoots = poolsToTake.filter((pool) => pool.preparationId === preparationId).map((pool) => pool.poolRoot);
  if (treesOutsidePools({ poolRoots, trees: registeredTrees.trees }).length > 0) {
    return { count: "heldByTree", kind: "keep" };
  }
  return { kind: "take", take: { manifestSha256, preparationId, reason: decision.reason } };
}

/**
 * Decide the whole plan: every pool that may go, then every spent preparation whose pool is gone or going.
 *
 * @param facts everything the scan read
 * @returns the plan with what it keeps counted by why, or the receipt mismatch that stops every removal
 */
export function decideDescriptionReviewReap({
  facts,
}: {
  facts: DescriptionReviewReapFacts;
}): Result<DescriptionReviewReapPlan, DescriptionReviewReapError> {
  const pools = decidePools({ pools: facts.pools });
  const preparationsToTake: PreparationToTake[] = [];
  const kept = { cleanPacketReceipt: 0, heldByPool: 0, heldByTree: 0, noReceipt: 0, unreadable: 0, unrecorded: 0 };
  for (const preparation of facts.preparations) {
    const receipt = receiptFor({ preparation, receipts: facts.receipts });
    if (receipt.isErr()) {
      return err(receipt.error);
    }
    const { keptPools, poolsToTake } = pools;
    const outcome = preparationOutcome({ keptPools, poolsToTake, preparation, receipt: receipt.value });
    if (outcome.kind === "keep") {
      kept[outcome.count] += 1;
      continue;
    }
    preparationsToTake.push(outcome.take);
  }
  return ok({ poolsToTake: pools.poolsToTake, preparationsToTake, retained: { ...kept, ...pools.retained } });
}
