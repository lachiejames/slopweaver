/**
 * The reading half of `./descriptionReviewReap.ts`'s effectful edge: every fact the plan is decided over, read before
 * anything is removed. `./descriptionReviewReapStore.ts` carries a plan out.
 *
 * ## What the scan reads, and the one place it looks
 *
 * The preparations under the selected home (one whose record cannot be read is a fact of its own, kept), every
 * receipt in its store (strictly bar a schema-1 one: any other unreadable receipt stops the whole run, since it may
 * be the one naming a preparation), each recorded packet's own worktree registrations, and the pools directory under
 * the one `poolParent` the caller names — `tmpdir()` in production. Nothing else on the machine is listed. No link
 * is followed: a preparations directory, a pool directory or an identity file that is a link is reported, never
 * resolved.
 */
import { lstatSync, readdirSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { basename, join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isRecord } from "#lib/parsers.js";
import { isNotFoundError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { runGitChecked } from "../../codex/gitRun.js";
import { observeSlotForRemoval } from "../../codex/snapshotLease.js";
import { unexpectedPoolEntries } from "../../codex/snapshotPoolReclaim.js";
import {
  SNAPSHOT_POOL_DIR,
  SNAPSHOT_POOL_IDENTITY_FILE,
  SNAPSHOT_POOL_SLOTS,
  snapshotPoolRoot,
} from "../../worktree/snapshotPoolPath.js";
import {
  type DescriptionReviewReapFacts,
  decidePacketPoolIdentity,
  type PoolReapFact,
  type PreparationReapFact,
} from "./descriptionReviewReap.js";
import { type DescriptionReviewReapError, DescriptionReviewReapErrors } from "./descriptionReviewReapErrors.js";
import { readRegisteredTrees } from "./descriptionReviewReapTrees.js";
import { newerPacketSchemaAt } from "./descriptionReviewReceiptListing.js";
import {
  PACKET_REPO_DIRNAME,
  preparationsDirectory,
  readPreparationAtRoot,
  readPreparationRecord,
  readReceipt,
  receiptsDirectory,
} from "./descriptionReviewStore.js";
import type { DescriptionReviewReceipt } from "./descriptionReviewTypes.js";

/**
 * The prefix a renamed-aside preparation directory carries; never a preparation id, which is a UUID.
 *
 * @internal shared with `./descriptionReviewReapStore.ts`, which renames under it, and
 *   `./descriptionReviewUnrecorded.ts`, which passes over it.
 */
export const REAP_TRASH_PREFIX = ".trash-";

/** The scan's read of the store and pools, with the real preparations path the identities are judged against. */
export interface DescriptionReviewReapScan {
  readonly facts: DescriptionReviewReapFacts;
  /** This home's preparations directory as a real path, or `undefined` when it does not exist. */
  readonly preparationsRoot: string | undefined;
}

/**
 * A path's own entry, a link not followed.
 *
 * @returns the entry, or `undefined` only when nothing is there; any other failure throws
 */
export function lstatIfThere({ path }: { path: string }): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error: unknown) {
    if (isNotFoundError({ error })) {
      return undefined;
    }
    throw error;
  }
}

/** A directory that must be a real directory when it is there: absent is `undefined`, a link or file throws. */
function directoryIfThere({ path, label }: { path: string; label: string }): string | undefined {
  const entry = lstatIfThere({ path });
  if (entry === undefined) {
    return undefined;
  }
  if (!entry.isDirectory()) {
    throw new Error(`${label} ${path} is not a directory (a link is never followed)`);
  }
  return realpathSync(path);
}

/** Every preparation directory, or just one, read as a fact. */
function scanPreparations({
  home,
  only,
  preparations,
}: {
  home: string;
  only: string | undefined;
  preparations: string | undefined;
}): readonly PreparationReapFact[] {
  if (preparations === undefined) {
    return [];
  }
  const ids = only === undefined ? readdirSync(preparations) : [only];
  const facts: PreparationReapFact[] = [];
  for (const preparationId of ids.toSorted()) {
    if (preparationId.startsWith(REAP_TRASH_PREFIX)) {
      facts.push({ kind: "unrecorded", preparationId });
      continue;
    }
    if (only !== undefined && lstatIfThere({ path: join(preparations, preparationId) }) === undefined) {
      continue;
    }
    const record = readPreparationRecord({ home, preparationId });
    if (record.isErr()) {
      // Kept, and the rest still decided: nothing records against or carries from a record this domain cannot read.
      facts.push({ kind: "unreadable", preparationId });
      continue;
    }
    if (record.value === undefined) {
      facts.push({ kind: "unrecorded", preparationId });
      continue;
    }
    const repoRoot = join(preparations, preparationId, PACKET_REPO_DIRNAME);
    const { manifestSha256 } = record.value;
    facts.push({ kind: "recorded", manifestSha256, preparationId, registeredTrees: readRegisteredTrees({ repoRoot }) });
  }
  return facts;
}

/** Whether the repository still at a packet's path is the one its preparation recorded, at the head it wrote. */
function packetProven({
  home,
  preparationId,
  repoRoot,
}: {
  home: string;
  preparationId: string;
  repoRoot: string;
}): boolean {
  try {
    const preparation = readPreparationAtRoot({ home, repoRoot });
    if (preparation.isErr() || preparation.value?.preparationId !== preparationId) {
      return false;
    }
    const head = runGitChecked({ args: ["rev-parse", "HEAD"], cwd: repoRoot, label: "git rev-parse HEAD" }).trim();
    return head === preparation.value.headSha;
  } catch {
    // A repository git cannot read is not proven to be the packet, so its pool is kept.
    return false;
  }
}

/** Every entry at a pool root the pool does not write; a pool that cannot be listed reports that as one. */
function poolRootStrays({ poolRoot }: { poolRoot: string }): readonly string[] {
  try {
    return unexpectedPoolEntries({ entries: readdirSync(poolRoot) });
  } catch (error: unknown) {
    return [`(the pool directory could not be listed: ${errorMessage({ error })})`];
  }
}

/** One pool directory read as a fact: its identity judged, then, for a packet pool, every slot and root entry. */
function scanPool({
  home,
  poolRoot,
  preparationsRoot,
}: {
  home: string;
  poolRoot: string;
  preparationsRoot: string | undefined;
}): PoolReapFact {
  const entry = lstatIfThere({ path: poolRoot });
  if (entry === undefined || !entry.isDirectory() || !/^[0-9a-f]{16}$/.test(basename(poolRoot))) {
    return { kind: "not-packet", poolRoot, reason: "wrong-shape" };
  }
  const identityPath = join(poolRoot, SNAPSHOT_POOL_IDENTITY_FILE);
  if (lstatIfThere({ path: identityPath })?.isFile() !== true) {
    return { kind: "not-packet", poolRoot, reason: "no-identity" };
  }
  if (preparationsRoot === undefined) {
    return { kind: "not-packet", poolRoot, reason: "other-home" };
  }
  const commonGitDir = readFileSync(identityPath, "utf8");
  const identity = decidePacketPoolIdentity({ commonGitDir, poolRoot, preparationsRoot });
  if (identity.kind === "not-packet") {
    return { kind: "not-packet", poolRoot, reason: identity.reason };
  }
  const there = lstatIfThere({ path: commonGitDir }) !== undefined;
  const { preparationId, repoRoot } = identity;
  return {
    commonGitDir,
    kind: "packet",
    poolRoot,
    preparationId,
    repoRoot,
    repository: there ? { kind: "present", proven: packetProven({ home, preparationId, repoRoot }) } : { kind: "gone" },
    slots: Array.from({ length: SNAPSHOT_POOL_SLOTS }, (_, index) => observeSlotForRemoval({ index, poolRoot })),
    unexpectedEntries: poolRootStrays({ poolRoot }),
  };
}

/** Whether a receipt file is a schema-1 record, written before comments were bound and read by nothing since. */
function isSchemaOneRecord({ path }: { path: string }): boolean {
  try {
    const parsed = safeJsonParse({ label: "description review receipt", text: readFileSync(path, "utf8") });
    return isRecord(parsed) && parsed["schemaVersion"] === 1;
  } catch {
    // A file that does not parse is not provably schema 1, so the strict read's refusal stands.
    return false;
  }
}

/**
 * Every receipt the plan is decided over, read strictly bar two shapes. A schema-1 receipt is skipped, since nothing
 * reads one, and so is a newer checkout's (`newerPacketSchemaAt`). Leaving a receipt out can only make the
 * preparation it names look unreviewed, which keeps it. Any other
 * file that does not read stops the whole run, since it may be the receipt naming a preparation — a listed name
 * the strict read finds no file at (a dangling link) included.
 */
function readReapReceipts({
  home,
}: {
  home: string;
}): Result<readonly DescriptionReviewReceipt[], DescriptionReviewReapError> {
  const directory = directoryIfThere({ label: "the receipts directory", path: receiptsDirectory({ home }) });
  if (directory === undefined) {
    return ok([]);
  }
  const receipts: DescriptionReviewReceipt[] = [];
  for (const name of readdirSync(directory).filter((one) => one.endsWith(".json"))) {
    const read = readReceipt({ home, manifestSha256: name.slice(0, -".json".length) });
    if (read.isErr()) {
      const path = join(directory, name);
      if (!isSchemaOneRecord({ path }) && newerPacketSchemaAt({ path }) === undefined) {
        return err(DescriptionReviewReapErrors.scanFailed({ detail: read.error.message }));
      }
      continue;
    }
    if (read.value === undefined) {
      return err(DescriptionReviewReapErrors.scanFailed({ detail: `receipt ${name} is listed but reads as no file` }));
    }
    receipts.push(read.value);
  }
  return ok(receipts);
}

/**
 * The pool root a preparation's packet repository was, or would be, keyed to under one pool parent.
 *
 * @param poolParent the directory the pools directory sits under
 * @param preparationsRoot this home's preparations directory, as a real path
 * @returns the pool root, whether or not anything is there
 */
export function expectedPoolRoot({
  poolParent,
  preparationId,
  preparationsRoot,
}: {
  poolParent: string;
  preparationId: string;
  preparationsRoot: string;
}): string {
  const commonGitDir = join(preparationsRoot, preparationId, PACKET_REPO_DIRNAME, ".git");
  return snapshotPoolRoot({ commonGitDir, poolParent });
}

/** Every pool directory under the pool parent, or just the one a single preparation's packet keys to. */
function scanPools({
  home,
  only,
  poolParent,
  preparationsRoot,
}: {
  home: string;
  only: string | undefined;
  poolParent: string;
  preparationsRoot: string | undefined;
}): readonly PoolReapFact[] {
  // Read for one preparation too, so the release refuses a linked pools directory exactly as the full scan does.
  const pools = directoryIfThere({ label: "the snapshot pools directory", path: join(poolParent, SNAPSHOT_POOL_DIR) });
  if (pools === undefined) {
    return [];
  }
  if (only !== undefined) {
    if (preparationsRoot === undefined) {
      return [];
    }
    const poolRoot = expectedPoolRoot({ poolParent, preparationId: only, preparationsRoot });
    return lstatIfThere({ path: poolRoot }) === undefined ? [] : [scanPool({ home, poolRoot, preparationsRoot })];
  }
  return readdirSync(pools)
    .toSorted()
    .map((name) => scanPool({ home, poolRoot: join(pools, name), preparationsRoot }));
}

/**
 * Read every fact the reap is decided over, before anything is removed.
 *
 * @param home the state home whose preparations and receipts are read
 * @param poolParent the directory the pools directory sits under; production passes `tmpdir()`
 * @param only one preparation id to read, with only the pool its packet keys to; every one when omitted
 * @returns the facts and the real preparations path, or why the store or pools could not be read whole
 */
export function scanDescriptionReviewReapFacts({
  home,
  poolParent,
  only,
}: {
  home: string;
  poolParent: string;
  only?: string;
}): Result<DescriptionReviewReapScan, DescriptionReviewReapError> {
  try {
    const preparationsRoot = directoryIfThere({
      label: "the preparations directory",
      path: preparationsDirectory({ home }),
    });
    const preparations = scanPreparations({ home, only, preparations: preparationsRoot });
    const receipts = readReapReceipts({ home });
    if (receipts.isErr()) {
      return err(receipts.error);
    }
    const pools = scanPools({ home, only, poolParent, preparationsRoot });
    return ok({ facts: { pools, preparations, receipts: receipts.value }, preparationsRoot });
  } catch (error: unknown) {
    return err(DescriptionReviewReapErrors.scanFailed({ detail: errorMessage({ error }) }));
  }
}
