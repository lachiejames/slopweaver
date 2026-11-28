/**
 * Remove ONE snapshot pool, the one a description review's own packet repository minted, once every pass of that
 * review has finished.
 *
 * ## Why a pool is ever removed
 *
 * A pool (`./snapshotPool.ts`) is kept so a repository's next pass reuses its slots. `github pr review-prepare`
 * builds a fresh packet repository for every description it reviews, and the pool is keyed by the repository's
 * common git dir, so each preparation mints a pool under the OS temp folder that no later pass ever leases from.
 * Nothing removed them, so they built up one per prepared description.
 *
 * ## The authority, and the lock
 *
 * The caller passes the `poolRoot` its own acquire returned (`TreeSnapshot.poolRoot`). This module never derives a
 * pool path and never lists the pools directory, so no other run's pool can be reached from here.
 *
 * There is no pool-wide lock: the lease is one marker per slot (`./snapshotLease.ts`). So removal takes EVERY
 * slot's lease first, minting a placeholder for each absent index so no acquirer can fill a gap mid-removal. It is
 * FAIL-CLOSED: one slot whose holder is not proven dead, one unknown marker, one lost rename, or any entry in the
 * pool directory the pool does not write (a `.mint-` in flight) stops it, and so does an identity file that no longer
reads the common git dir a reap judged the pool by. Then nothing is removed bar this run's
 * own placeholders, every real slot it claimed goes back to `state.free`, and the failure is reported.
 *
 * Holding all eight, it deregisters each slot's tree from the packet repository, renames the whole pool directory
 * aside, and removes that. The rename is the boundary: a pass that mints a NEW pool at the same path afterwards
 * owns a different directory, which this never touches. A removal stopped after that rename names the aside path it
 * left, and a placeholder of its own it could not remove is named in the failure too. The witness then checks that the renamed directory is
 * gone and that git lists none of the slot trees, and the act is journalled in the reclaim ledger.
 *
 * ## A pool whose repository is already gone
 *
 * `github pr review-reap` removes pools stranded after their packet repository was removed. Then there is no
 * repository to deregister from: the registrations lived in its common git dir, and they went with it. The caller
 * says which case it holds (`repository`), and a GONE repository is checked again while every lease is held: if
 * anything is at its common git dir by then, a repository came back that the slots could belong to, and the pool is
 * left in place. A slot's own entries besides its lease marker (a `tree`, a stray directory) go with the pool, since
 * every lease is held and the pool directory holds nothing it does not write.
 *
 * Nothing here throws, and nothing here moves a verdict: the caller reports the outcome beside it.
 */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isNotFoundError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { findWorktreeAtPath, parseWorktreeListPorcelain } from "../cmux/worktreeList.js";
import { appendReclaimRow } from "../home/reclaim/journalStore.js";
import { sizeScratch } from "../home/reclaim/run.js";
import { SNAPSHOT_POOL_IDENTITY_FILE, SNAPSHOT_POOL_SLOTS } from "../worktree/snapshotPoolPath.js";
import { GIT_TREE_WRITE_TIMEOUT_MS, runGitChecked } from "./gitRun.js";
import { snapshotGitPrefix } from "./snapshot.js";
import type { SnapshotGit } from "./snapshotCheckout.js";
import { claimSlotForRemoval, type RemovalSlotClaim, releaseHeldSlot } from "./snapshotLease.js";
import {
  type SnapshotPoolReclaimError,
  SnapshotPoolReclaimErrors,
  withLeftPlaceholders,
} from "./snapshotPoolReclaimErrors.js";

/** The ledger's root and class for this act, distinct from every `home reclaim` root. */
const LEDGER_ROOT = "snapshot-pool";
const LEDGER_TAKES = "description-review-pool";

/**
 * The repository a pool's slots were registered against: still there, so each slot's tree is deregistered through
 * it, or gone, with the common git dir the pool's identity names, which must still be absent when the pool goes.
 */
export type PoolRepository =
  { readonly kind: "present"; readonly repoRoot: string } | { readonly kind: "gone"; readonly commonGitDir: string };

/** Run right after every slot is claimed; a test's seam into that instant, and production passes none. */
export type AfterClaims = (args: { poolRoot: string }) => void;

/** What a completed removal freed. */
export interface PoolReclaimed {
  readonly freedBytes: number;
  /** Slot directories that existed before the removal took them, placeholders not counted. */
  readonly removedSlots: number;
}

/**
 * The entries of a pool directory that the pool itself does not write — pure. The identity file and
 * `slot-<k>` for every index under the cap are expected. Anything else, a `.mint-` in flight or a half-written
 * `.identity-`, is somebody else's moment and blocks the removal.
 *
 * @param entries the pool directory's entries
 * @returns the unexpected ones, empty when the directory holds only what the pool writes
 */
export function unexpectedPoolEntries({ entries }: { entries: readonly string[] }): readonly string[] {
  const expected = new Set([
    SNAPSHOT_POOL_IDENTITY_FILE,
    ...Array.from({ length: SNAPSHOT_POOL_SLOTS }, (_, index) => `slot-${String(index)}`),
  ]);
  return entries.filter((entry) => !expected.has(entry));
}

/**
 * Remove the one pool at `poolRoot`, under every slot's lease, then witness and journal it.
 *
 * @param poolRoot the pool directory the caller's own acquire returned, or one a reap proved this home's packet minted
 * @param repository the packet repository the slots are registered against, or the common git dir of one now gone
 * @param ledgerPath the reclaim ledger the act is journalled into
 * @param nowIso the clock the ledger row is stamped with
 * @param session who ran it, for the ledger row
 * @param identity when given, the exact common git dir the pool's identity file must still read while every lease is
 *   held; a reap passes the one it judged the pool by, so an identity rewritten since then keeps the pool
 * @param git the git seam; production runs `runGitChecked`
 * @param afterClaims run once every slot is claimed, so a test can move the world at that instant; production
 *   passes none
 * @returns what was freed, or why the pool, or part of it, was left in place, naming any path it was left at
 */
export function reclaimSnapshotPool({
  poolRoot,
  repository,
  ledgerPath,
  nowIso,
  session,
  identity,
  git = runGitChecked,
  afterClaims,
}: {
  poolRoot: string;
  repository: PoolRepository;
  ledgerPath: string;
  nowIso: () => string;
  session: string;
  identity?: string;
  git?: SnapshotGit;
  afterClaims?: AfterClaims;
}): Result<PoolReclaimed, SnapshotPoolReclaimError> {
  if (!existsSync(poolRoot)) {
    return ok({ freedBytes: 0, removedSlots: 0 });
  }
  const whole = holdWholePool({ afterClaims, git, identity, poolRoot, repository });
  if (whole.isErr()) {
    return err(whole.error);
  }
  const { bytes, held } = whole.value;
  const removed = removeAside({ held, poolRoot });
  if (removed.isErr()) {
    return err(removed.error);
  }
  const witnessed = witness({ git, held, removed: removed.value, repository });
  if (witnessed.isErr()) {
    return err(witnessed.error);
  }
  const reclaimed = { freedBytes: bytes, removedSlots: held.filter((claim) => claim.existed).length };
  const journalled = appendReclaimRow({
    path: ledgerPath,
    row: {
      atIso: nowIso(),
      freedBytes: reclaimed.freedBytes,
      removedEntries: reclaimed.removedSlots,
      root: LEDGER_ROOT,
      session,
      takes: LEDGER_TAKES,
      witnessHeld: true,
    },
  });
  if (journalled.isErr()) {
    return err(SnapshotPoolReclaimErrors.ledgerFailed({ detail: journalled.error.message }));
  }
  return ok(reclaimed);
}

/** One slot this removal holds the lease on. */
type ClaimedSlot = Extract<RemovalSlotClaim, { kind: "claimed" }>;

/**
 * Take every slot's lease, check the directory holds only what the pool writes, size it, and deregister every
 * slot's tree — or, on the first thing that stops it, put every claim back and say why. Nothing is removed here.
 */
function holdWholePool({
  afterClaims,
  git,
  identity,
  poolRoot,
  repository,
}: {
  afterClaims: AfterClaims | undefined;
  git: SnapshotGit;
  identity: string | undefined;
  poolRoot: string;
  repository: PoolRepository;
}): Result<{ bytes: number; held: readonly ClaimedSlot[] }, SnapshotPoolReclaimError> {
  const claims = Array.from({ length: SNAPSHOT_POOL_SLOTS }, (_, index) => claimSlotForRemoval({ index, poolRoot }));
  const held = claims.filter((claim): claim is ClaimedSlot => claim.kind === "claimed");
  afterClaims?.({ poolRoot });
  const ready = readyToRemove({ claims, git, held, identity, poolRoot, repository });
  if (ready.isErr()) {
    const left = undoClaims({ claims, poolRoot });
    return err(withLeftPlaceholders({ error: ready.error, left }));
  }
  return ok({ bytes: ready.value, held });
}

/** Every check before the removal, in order, answering the pool's size once all of them hold. */
function readyToRemove({
  claims,
  git,
  held,
  identity,
  poolRoot,
  repository,
}: {
  claims: readonly RemovalSlotClaim[];
  git: SnapshotGit;
  held: readonly ClaimedSlot[];
  identity: string | undefined;
  poolRoot: string;
  repository: PoolRepository;
}): Result<number, SnapshotPoolReclaimError> {
  const blocked = claims.flatMap((claim, index) => (claim.kind === "blocked" ? [{ index, reason: claim.reason }] : []));
  if (blocked.length > 0) {
    return err(SnapshotPoolReclaimErrors.slotHeld({ blocked }));
  }
  if (identity !== undefined && !identityReads({ identity, poolRoot })) {
    return err(SnapshotPoolReclaimErrors.identityChanged({ identity }));
  }
  let unexpected: readonly string[];
  try {
    unexpected = unexpectedPoolEntries({ entries: readdirSync(poolRoot) });
  } catch (error: unknown) {
    return err(SnapshotPoolReclaimErrors.removeFailed({ detail: errorMessage({ error }) }));
  }
  if (unexpected.length > 0) {
    return err(SnapshotPoolReclaimErrors.unexpectedEntry({ entries: unexpected }));
  }
  const sized = sizeScratch({ absolute: dirname(poolRoot), relativePath: basename(poolRoot) });
  if (sized.isErr()) {
    return err(SnapshotPoolReclaimErrors.removeFailed({ detail: sized.error.message }));
  }
  if (repository.kind === "gone") {
    return anythingAt({ path: repository.commonGitDir })
      ? err(SnapshotPoolReclaimErrors.repositoryReappeared({ commonGitDir: repository.commonGitDir }))
      : ok(sized.value.bytes);
  }
  return deregisterAll({ git, held, repoRoot: repository.repoRoot }).map(() => sized.value.bytes);
}

/** Whether the pool's identity file is a plain file reading exactly `identity`; anything unreadable is a no. */
function identityReads({ identity, poolRoot }: { identity: string; poolRoot: string }): boolean {
  const path = join(poolRoot, SNAPSHOT_POOL_IDENTITY_FILE);
  try {
    return lstatSync(path).isFile() && readFileSync(path, "utf8") === identity;
  } catch {
    // An identity that cannot be read names no repository, so it is not the one the caller judged the pool by.
    return false;
  }
}

/** Whether ANY entry is at a path, a dangling symlink included, which `existsSync` would read as absent. */
function anythingAt({ path }: { path: string }): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error: unknown) {
    return !isNotFoundError({ error });
  }
}

/**
 * Put every claim back: a real slot's lease returns to `state.free`, and a placeholder this run minted is
 * removed, since it holds nothing but this run's own marker. A placeholder that will not go is answered by where it
 * is left: under its slot name it carries this process's busy marker, so it reads as a dead holder's once this
 * process exits and the next acquirer rebuilds it; under its aside name it blocks the pool as an unexpected entry.
 */
function undoClaims({
  claims,
  poolRoot,
}: {
  claims: readonly RemovalSlotClaim[];
  poolRoot: string;
}): readonly string[] {
  const left: string[] = [];
  for (const claim of claims) {
    if (claim.kind !== "claimed") {
      continue;
    }
    if (claim.existed) {
      releaseHeldSlot({ held: claim.held });
      continue;
    }
    const trash = join(poolRoot, `.trash-${randomUUID()}`);
    let at = claim.held.slot;
    try {
      renameSync(claim.held.slot, trash);
      at = trash;
      rmSync(trash, { force: true, recursive: true });
    } catch {
      // Named in the failure the caller reports, never dropped: `at` is wherever the placeholder now is.
      left.push(at);
    }
  }
  return left;
}

/** Deregister every held slot whose tree is there, stopping at the first that git refuses. */
function deregisterAll({
  git,
  held,
  repoRoot,
}: {
  git: SnapshotGit;
  held: readonly ClaimedSlot[];
  repoRoot: string;
}): Result<true, SnapshotPoolReclaimError> {
  for (const [index, claim] of held.entries()) {
    if (!existsSync(claim.held.tree)) {
      continue;
    }
    try {
      git({
        args: [
          ...snapshotGitPrefix({ staging: claim.held.slot }),
          "worktree",
          "remove",
          "--force",
          "--force",
          claim.held.tree,
        ],
        cwd: repoRoot,
        label: "git worktree remove",
        timeoutMs: GIT_TREE_WRITE_TIMEOUT_MS,
      });
    } catch (error: unknown) {
      return err(SnapshotPoolReclaimErrors.deregisterFailed({ detail: errorMessage({ error }), index }));
    }
  }
  return ok(true);
}

/**
 * Rename the pool directory aside, then remove it, so a pool minted at the same path afterwards is never reached.
 * A refused rename leaves the pool where it was, so every claim goes back; once renamed, the claims went with it.
 */
function removeAside({
  held,
  poolRoot,
}: {
  held: readonly ClaimedSlot[];
  poolRoot: string;
}): Result<string, SnapshotPoolReclaimError> {
  const trash = join(dirname(poolRoot), `.trash-${randomUUID()}`);
  try {
    renameSync(poolRoot, trash);
  } catch (error: unknown) {
    const left = undoClaims({ claims: held, poolRoot });
    const failed = SnapshotPoolReclaimErrors.removeFailed({ detail: errorMessage({ error }) });
    return err(withLeftPlaceholders({ error: failed, left }));
  }
  try {
    rmSync(trash, { force: true, recursive: true });
  } catch (error: unknown) {
    return err(SnapshotPoolReclaimErrors.leftAside({ detail: errorMessage({ error }), trash }));
  }
  return ok(trash);
}

/**
 * Prove the renamed directory is gone and, while the repository is there, that git lists none of the slot trees it
 * held. A gone repository lists nothing, so the directory is the whole witness.
 */
function witness({
  git,
  held,
  removed,
  repository,
}: {
  git: SnapshotGit;
  held: readonly ClaimedSlot[];
  removed: string;
  repository: PoolRepository;
}): Result<true, SnapshotPoolReclaimError> {
  if (anythingAt({ path: removed })) {
    return err(SnapshotPoolReclaimErrors.witnessFailed({ detail: "it is still there", trash: removed }));
  }
  if (repository.kind === "gone") {
    return ok(true);
  }
  let listed: string;
  try {
    listed = git({
      args: ["worktree", "list", "--porcelain"],
      cwd: repository.repoRoot,
      label: "git worktree list",
    });
  } catch (error: unknown) {
    return err(
      SnapshotPoolReclaimErrors.witnessFailed({
        detail: `git worktree list failed: ${errorMessage({ error })}`,
        trash: removed,
      }),
    );
  }
  const worktrees = parseWorktreeListPorcelain({ text: listed });
  const still = held.filter((claim) => findWorktreeAtPath({ path: claim.held.tree, worktrees }) !== undefined);
  if (still.length > 0) {
    return err(
      SnapshotPoolReclaimErrors.witnessFailed({
        detail: `git still lists ${String(still.length)} slot tree(s)`,
        trash: removed,
      }),
    );
  }
  return ok(true);
}
