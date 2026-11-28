/**
 * How removing one snapshot pool (`./snapshotPoolReclaim.ts`) can stop. One union for that bounded module, per
 * `.claude/rules/error-handling.md`; every message is worded once, by its factory.
 */
import type { RemovalBlock } from "./snapshotLease.js";

/** A slot left in place, and why. */
export interface HeldSlotBlock {
  readonly index: number;
  readonly reason: RemovalBlock;
}

/** The pool holds a slot this run may not take. */
export interface PoolSlotHeldError {
  readonly code: "POOL_SLOT_HELD";
  readonly message: string;
  readonly blocked: readonly HeldSlotBlock[];
}

/** The pool directory holds an entry the pool does not write. */
export interface PoolUnexpectedEntryError {
  readonly code: "POOL_UNEXPECTED_ENTRY";
  readonly message: string;
  readonly entries: readonly string[];
}

/** Git would not deregister a slot's tree. */
export interface PoolDeregisterFailedError {
  readonly code: "POOL_DEREGISTER_FAILED";
  readonly message: string;
  readonly index: number;
}

/** Sizing, renaming or removing the pool directory failed. */
export interface PoolRemoveFailedError {
  readonly code: "POOL_REMOVE_FAILED";
  readonly message: string;
}

/** The pool directory was renamed aside and then could not be removed, so it is left under its aside name. */
export interface PoolLeftAsideError {
  readonly code: "POOL_LEFT_ASIDE";
  readonly message: string;
  readonly trash: string;
}

/** After removal, the directory or a slot's registration is still there. */
export interface PoolWitnessFailedError {
  readonly code: "POOL_WITNESS_FAILED";
  readonly message: string;
  /** The aside name the pool directory was renamed to before removal. */
  readonly trash: string;
}

/** The pool is gone but the ledger row could not be written. */
export interface PoolLedgerFailedError {
  readonly code: "POOL_LEDGER_FAILED";
  readonly message: string;
}

/** A repository the caller read as gone is at its common git dir again, so the slots may be its. */
export interface PoolRepositoryReappearedError {
  readonly code: "POOL_REPOSITORY_REAPPEARED";
  readonly message: string;
  readonly commonGitDir: string;
}

/** The pool's identity file no longer names the repository the caller judged it by, so it may be another's pool. */
export interface PoolIdentityChangedError {
  readonly code: "POOL_IDENTITY_CHANGED";
  readonly message: string;
}

/** Every way removing a pool can stop. */
export type SnapshotPoolReclaimError =
  | PoolIdentityChangedError
  | PoolSlotHeldError
  | PoolUnexpectedEntryError
  | PoolDeregisterFailedError
  | PoolRemoveFailedError
  | PoolLeftAsideError
  | PoolWitnessFailedError
  | PoolLedgerFailedError
  | PoolRepositoryReappearedError;

/** Factories for {@link SnapshotPoolReclaimError}, so every message is worded once. */
export const SnapshotPoolReclaimErrors = {
  deregisterFailed: ({ index, detail }: { index: number; detail: string }): PoolDeregisterFailedError => ({
    code: "POOL_DEREGISTER_FAILED",
    index,
    message: `git would not deregister slot-${String(index)}'s tree (${detail}); the pool was left in place`,
  }),
  identityChanged: ({ identity }: { identity: string }): PoolIdentityChangedError => ({
    code: "POOL_IDENTITY_CHANGED",
    message: `left the pool in place: its identity file no longer reads ${identity}, so it may be another repository's`,
  }),
  leftAside: ({ detail, trash }: { detail: string; trash: string }): PoolLeftAsideError => ({
    code: "POOL_LEFT_ASIDE",
    message: `the pool directory was renamed aside to ${trash} but could not be removed (${detail}); it is left there`,
    trash,
  }),
  ledgerFailed: ({ detail }: { detail: string }): PoolLedgerFailedError => ({
    code: "POOL_LEDGER_FAILED",
    message: `the pool was removed but its reclaim-ledger row could not be written (${detail})`,
  }),
  removeFailed: ({ detail }: { detail: string }): PoolRemoveFailedError => ({
    code: "POOL_REMOVE_FAILED",
    message: `the pool directory could not be removed (${detail})`,
  }),
  repositoryReappeared: ({ commonGitDir }: { commonGitDir: string }): PoolRepositoryReappearedError => ({
    code: "POOL_REPOSITORY_REAPPEARED",
    commonGitDir,
    message: `left the pool in place: something is at ${commonGitDir} again, so its slots may belong to that repository`,
  }),
  slotHeld: ({ blocked }: { blocked: readonly HeldSlotBlock[] }): PoolSlotHeldError => ({
    blocked,
    code: "POOL_SLOT_HELD",
    message: `left the pool in place: ${blocked.map((b) => `slot-${String(b.index)} ${b.reason}`).join(", ")}`,
  }),
  unexpectedEntry: ({ entries }: { entries: readonly string[] }): PoolUnexpectedEntryError => ({
    code: "POOL_UNEXPECTED_ENTRY",
    entries,
    message: `left the pool in place: it holds ${String(entries.length)} entr(ies) the pool does not write`,
  }),
  witnessFailed: ({ detail, trash }: { detail: string; trash: string }): PoolWitnessFailedError => ({
    code: "POOL_WITNESS_FAILED",
    message: `the pool removal's witness failed for the directory renamed aside to ${trash}: ${detail}`,
    trash,
  }),
} as const;

/**
 * The same failure, saying which of this run's removal placeholders could not be removed and where each is left.
 *
 * @param error the failure the removal stopped on
 * @param left every placeholder path left behind, empty when all of them went
 * @returns the failure unchanged when nothing was left, else with every left path named in its message
 */
export function withLeftPlaceholders({
  error,
  left,
}: {
  error: SnapshotPoolReclaimError;
  left: readonly string[];
}): SnapshotPoolReclaimError {
  if (left.length === 0) {
    return error;
  }
  const where = left.join(", ");
  return { ...error, message: `${error.message}; a removal placeholder could not be removed and is left at ${where}` };
}
