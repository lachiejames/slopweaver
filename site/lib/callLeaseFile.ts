/**
 * The call lease as a FILE in the hold directory the production server was started with — the one place a lease is
 * written or removed, so the page's beat (`/api/console/call`) and the mint's own hold (`/api/talk/offer`) cannot
 * drift apart. `scripts/docs-site.sh`'s refresh round reads every unexpired `calls/*.json` and holds its swap while
 * one stands; `site/lib/consoleHold.ts` says why.
 */
import { randomUUID } from "node:crypto";
import { access, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { CallLease } from "./consoleHold";

/** The environment variable `scripts/docs-site.sh` starts a production server with. */
export const HOLD_DIR_ENV = "SLOPWEAVER_CONSOLE_HOLD_DIR";

/**
 * The hold directory this server was started with, or `undefined` for a server with no rebuild to hold — `yarn dev`,
 * a build CI runs.
 *
 * @returns the directory, or `undefined`
 */
export function consoleHoldDir(): string | undefined {
  const dir = process.env[HOLD_DIR_ENV];
  if (dir === undefined || dir === "") {
    return undefined;
  }
  return dir;
}

/**
 * Replace one file atomically and durably: stage a uniquely named sibling, fsync it, rename it over the target, then
 * flush the directory. `site/` never imports `src/`, so this is `src/lib/writeAtomic.ts`'s `writeFileAtomic` written
 * out in the same shape. The staged name carries a uuid so two beats for one call never share a temp file (a
 * pid-only name made the second rename fail with ENOENT), `wx` turns an impossible collision into an error, and a
 * failure removes the stage instead of leaving it beside the lease (best effort: a directory that lost write
 * permission cannot have the stage removed either, and the original error still surfaces).
 *
 * @param contents the whole new body
 * @param path the file to replace
 */
async function writeFileAtomic({ contents, path }: { contents: string; path: string }): Promise<void> {
  const staged = `${path}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    const handle = await open(staged, "wx");
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(staged, path);
  } catch (error: unknown) {
    // Best effort: when the failure was the directory losing write permission the removal fails the same way, and
    // the caller must still see the write's own error rather than the cleanup's.
    await rm(staged, { force: true }).catch(() => undefined);
    throw error;
  }
  // A directory cannot be flushed on every platform; the lease's own bytes are already on the device.
  await flushDirectory({ path: dirname(path) });
}

/** Flush a directory so a rename or removal in it survives a crash, best effort as in {@link writeFileAtomic}. */
async function flushDirectory({ path }: { path: string }): Promise<void> {
  try {
    const directory = await open(path, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    // A directory cannot be flushed on every platform.
  }
}

/** The lease file one call's beats write, the only name the refresh round and the desktop app read. */
function leasePath({ dir, callId }: { dir: string; callId: string }): string {
  return join(dir, "calls", `${callId}.json`);
}

/** The hang-up's marker beside the lease: not a `.json`, so neither reader of `calls/*.json` ever counts it. */
function endedPath({ dir, callId }: { dir: string; callId: string }): string {
  return join(dir, "calls", `${callId}.ended`);
}

/**
 * Whether a call has been hung up. Only a missing marker reads as not ended: an unreadable directory throws, so a
 * permission or I/O failure never lets a late beat restore a lease.
 */
async function isEnded({ dir, callId }: { dir: string; callId: string }): Promise<boolean> {
  try {
    await access(endedPath({ callId, dir }));
    return true;
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return false;
    }
    throw error;
  }
}

/**
 * Write one lease as a call STARTS — the mint's own hold (`site/lib/mintHold.ts`) — renamed into place so the refresh
 * round's `jq` never reads a half-written file. A start is the one write that clears a hang-up marker under the same
 * id; a live beat never does ({@link writeLiveCallLease}).
 *
 * @param dir the hold directory
 * @param lease the lease, whose `callId` names its file
 */
export async function writeCallLease({ dir, lease }: { dir: string; lease: CallLease }): Promise<void> {
  await mkdir(join(dir, "calls"), { recursive: true });
  await rm(endedPath({ callId: lease.callId, dir }), { force: true });
  await writeFileAtomic({ contents: JSON.stringify(lease), path: leasePath({ callId: lease.callId, dir }) });
}

/**
 * Remove one lease, which ends its hold at once, leaving no hang-up marker — a mint that never opened a call, which
 * no page beats for. A lease already gone is no failure.
 *
 * @param dir the hold directory
 * @param callId the id the lease was written under
 */
export async function removeCallLease({ dir, callId }: { dir: string; callId: string }): Promise<void> {
  await rm(leasePath({ callId, dir }), { force: true });
}

/** The three effects one live beat is made of, so the order between them is a unit test over plain functions. */
export interface LiveCallLeaseSeams {
  /** Whether the call has been hung up, read once before the write and once after it. */
  readonly ended: () => Promise<boolean>;
  /** Write the lease; resolves only once it is renamed into place. */
  readonly writeLease: () => Promise<void>;
  readonly removeLease: () => Promise<void>;
}

/** What one live beat did: wrote its lease, or found the call hung up and left no lease. */
export type LiveCallLeaseResult = "ended" | "written";

/**
 * Order one live beat against the call's hang-up. A beat already in flight when the page hangs up can reach the
 * route after the hang-up, or rename its lease into place after the hang-up removed it, and either way a lease the
 * call no longer keeps would hold the rebuild swap for a lease's worth (`CALL_LEASE_MS`). The hang-up writes its marker BEFORE
 * it removes the lease ({@link endCallLease}), so reading the marker again AFTER the write sees every hang-up the
 * write could have raced while that marker still stands, and removes what the write put back.
 *
 * @param seams the marker read, the lease write and the lease removal
 * @returns `"ended"` when the call was hung up and no lease of this beat stands, `"written"` otherwise
 */
export async function settleLiveCallLease({ seams }: { seams: LiveCallLeaseSeams }): Promise<LiveCallLeaseResult> {
  if (await seams.ended()) {
    return "ended";
  }
  await seams.writeLease();
  if (!(await seams.ended())) {
    return "written";
  }
  await seams.removeLease();
  return "ended";
}

/**
 * Write one live beat's lease, unless the call has been hung up — {@link settleLiveCallLease} over the hold
 * directory.
 *
 * @param dir the hold directory
 * @param lease the lease, whose `callId` names its file
 * @returns whether the lease was written or the call had ended
 */
export async function writeLiveCallLease({
  dir,
  lease,
}: {
  dir: string;
  lease: CallLease;
}): Promise<LiveCallLeaseResult> {
  const { callId } = lease;
  await mkdir(join(dir, "calls"), { recursive: true });
  return settleLiveCallLease({
    seams: {
      ended: () => isEnded({ callId, dir }),
      removeLease: () => removeCallLease({ callId, dir }),
      writeLease: () => writeFileAtomic({ contents: JSON.stringify(lease), path: leasePath({ callId, dir }) }),
    },
  });
}

/**
 * Hang a call up: write its marker, durably, THEN remove its lease, so any live beat still in flight finds the
 * marker after its own write and takes that lease back down ({@link settleLiveCallLease}). The marker's one line is
 * this server's pid, and `scripts/docs-site.sh`'s `clear_ended_call_leases` removes a marker only once that pid is
 * gone: while one server serves the hold directory, a beat still finishing is a request inside that very process,
 * and its request has no deadline any age could be measured against.
 *
 * @param dir the hold directory
 * @param callId the id the call's lease was written under
 */
export async function endCallLease({ dir, callId }: { dir: string; callId: string }): Promise<void> {
  const calls = join(dir, "calls");
  await mkdir(calls, { recursive: true });
  await writeFileAtomic({ contents: `${String(process.pid)}\n`, path: endedPath({ callId, dir }) });
  await removeCallLease({ callId, dir });
  await flushDirectory({ path: calls });
}
