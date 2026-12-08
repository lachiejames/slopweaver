/**
 * The clearing marker a stale private-terms lock is cleared under: a directory named for the dead lock's full digest,
 * holding exactly one file named by its owner's token (`<pid>-<nonce>`, body the pid), staged in a private candidate
 * directory and renamed into place. A directory rename succeeds onto an absent or EMPTY directory and fails on a
 * populated one, so it is the only way in and at most one live process owns a marker; a dead owner is reclaimed by
 * unlinking its exact token and an `rmdir` the kernel refuses once a later owner has filled the directory. Why the lock
 * needs it, and the argument that a live lock never leaves its path, is `./privateTermsLock.ts`'s header; the protocol
 * is the one `../admit/operationLock.ts` measured.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "#lib/hash.js";
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";
import { removeEntry } from "#lib/writeAtomic.js";

import type { PidAlive, PrivateTermsLockRefusal } from "./privateTermsLock.js";

/** A clearing marker one process owns: its directory and the token file it put there. */
export interface ClearingMarker {
  readonly path: string;
  readonly token: string;
}

/** What stands in a clearing marker's directory when a rename found it occupied. */
type MarkerOccupant =
  | { readonly kind: "gone" }
  | { readonly kind: "owner"; readonly pid: number; readonly token: string }
  | { readonly kind: "malformed"; readonly why: string };

/** How many times a clear may go round after other processes moved the marker under it. Only contention no caller
 * here has a use for reaches it; exhausting it refuses rather than spins (`../admit/operationLock.ts`'s rounds). */
const MAX_CLEARING_ROUNDS = 8;

/** Separates two marker tokens minted by ONE process exactly, where the random half separates processes. */
let markersThisProcess = 0;

/** The filesystem error code an unknown throw carries, when it carries one. */
function errorCode({ error }: { error: unknown }): unknown {
  return isRecord(error) ? error["code"] : undefined;
}

/** Run one removal, tolerating only the named race codes: anything else is a real fault and throws. */
function tolerating({ codes, remove }: { codes: readonly string[]; remove: () => void }): void {
  try {
    remove();
  } catch (error: unknown) {
    if (!codes.includes(String(errorCode({ error })))) {
      throw error;
    }
  }
}

/**
 * The marker a clear of these dead lock bytes takes: the FULL digest, so no prefix collision can share one.
 *
 * @param path the lock file's path
 * @param judged the dead lock's exact bytes
 * @returns the marker directory's path
 */
export function clearingMarkerPath({ path, judged }: { path: string; judged: string }): string {
  return `${path}.clearing-${sha256Hex({ bytes: judged })}`;
}

/**
 * The pid a marker token names, only when the token is `<pid>-<nonce>` and its body names the same pid.
 *
 * @returns the owner's pid, or undefined for a token or body that does not have that exact shape
 */
function markerOwnerPid({ token, body }: { token: string; body: string }): number | undefined {
  const match = /^([1-9]\d*)-\S+$/.exec(token);
  if (match === null || body !== `${match[1]!}\n`) {
    return undefined;
  }
  return Number(match[1]);
}

/**
 * Read one directory entry or file, answering undefined when it is not there.
 *
 * @returns what the read returned, or undefined on ENOENT
 */
function unlessMissing<T>({ read }: { read: () => T }): T | undefined {
  try {
    return read();
  } catch (error: unknown) {
    if (errorCode({ error }) === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/**
 * Read what occupies a marker. One that vanished or emptied between the rename and this read is gone, for the caller
 * to go round; more than one entry, or one of the wrong shape, no conforming process writes.
 *
 * @returns gone, its one owner, or why it is malformed
 */
function readMarkerOccupant({ path }: { path: string }): MarkerOccupant {
  const entries = unlessMissing({ read: () => readdirSync(path) });
  if (entries === undefined || entries.length === 0) {
    return { kind: "gone" };
  }
  const [token] = entries;
  if (entries.length > 1 || token === undefined) {
    return { kind: "malformed", why: `${String(entries.length)} entries in ${path}, where an owner writes one` };
  }
  const body = unlessMissing({ read: () => readFileSync(join(path, token), "utf8") });
  if (body === undefined) {
    return { kind: "gone" };
  }
  const pid = markerOwnerPid({ body, token });
  if (pid === undefined) {
    return { kind: "malformed", why: `${join(path, token)} is not a clearing owner's token` };
  }
  return { kind: "owner", pid, token };
}

/**
 * Remove one owner from a marker: its token by the name only it carries, then the directory only if that left it
 * empty. Either already gone, or the directory filled by a later owner, means another process moved first.
 *
 * @param marker the owner to remove, this process's own on release or a dead one being reclaimed
 */
export function removeMarkerOwner({ marker }: { marker: ClearingMarker }): void {
  tolerating({
    codes: ["ENOENT"],
    remove: () => {
      unlinkSync(join(marker.path, marker.token));
    },
  });
  tolerating({
    codes: ["ENOENT", "ENOTEMPTY", "EEXIST"],
    remove: () => {
      rmdirSync(marker.path);
    },
  });
}

/**
 * Judge an occupied marker: refuse a live owner or a malformed marker, and reclaim a dead owner's.
 *
 * @returns a refusal, or undefined to go round
 */
function judgeMarker({ path, pidAlive }: { path: string; pidAlive: PidAlive }): PrivateTermsLockRefusal | undefined {
  const occupant = readMarkerOccupant({ path });
  if (occupant.kind === "malformed") {
    return { cause: new Error(occupant.why), kind: "io" };
  }
  if (occupant.kind === "gone") {
    return undefined;
  }
  if (pidAlive({ pid: occupant.pid })) {
    return { kind: "held", why: `another edit is clearing a stale lock: pid ${String(occupant.pid)} is running` };
  }
  removeMarkerOwner({ marker: { path, token: occupant.token } });
  return undefined;
}

/**
 * Rename the candidate into place. Linux answers a populated target directory with either `ENOTEMPTY` or `EEXIST`.
 *
 * @returns true when installed, false when a populated marker is in the way
 */
function installCandidate({ candidate, path }: { candidate: string; path: string }): boolean {
  try {
    renameSync(candidate, path);
    return true;
  } catch (error: unknown) {
    const code = errorCode({ error });
    if (code === "ENOTEMPTY" || code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

/**
 * Own the marker just installed only once this token is what stands in it, not merely because a rename succeeded.
 *
 * @returns the marker owned, or an io refusal when something else stands there
 */
function claimInstalled({ path, token }: ClearingMarker): Result<ClearingMarker, PrivateTermsLockRefusal> {
  const claimed = readMarkerOccupant({ path });
  const ours = claimed.kind === "owner" && claimed.token === token;
  if (!ours) {
    return err({ cause: new Error(`${path} was installed without this clear's own token in it`), kind: "io" });
  }
  return ok({ path, token });
}

/**
 * Install the candidate, or judge and reclaim what is in the way, until one of them settles it.
 *
 * @returns the marker owned, or why it was not taken
 */
function contestMarker({
  candidate,
  marker,
  pidAlive,
  state,
}: {
  candidate: string;
  marker: ClearingMarker;
  pidAlive: PidAlive;
  state: { installed: boolean };
}): Result<ClearingMarker, PrivateTermsLockRefusal> {
  for (let round = 0; round < MAX_CLEARING_ROUNDS; round += 1) {
    if (installCandidate({ candidate, path: marker.path })) {
      state.installed = true;
      return claimInstalled(marker);
    }
    const refusal = judgeMarker({ path: marker.path, pidAlive });
    if (refusal !== undefined) {
      return err(refusal);
    }
  }
  return err({ kind: "held", why: `the clearing marker kept changing across ${String(MAX_CLEARING_ROUNDS)} rounds` });
}

/**
 * Take a clearing marker: a private candidate holding this process's token, renamed into place. The candidate is
 * removed on the way out only while it is still private; once installed its old name is never touched again. A
 * filesystem fault throws, for the caller to report.
 *
 * @param path the marker directory's path
 * @param pidAlive whether an occupying owner's pid still runs
 * @returns the marker now owned, or why it was not taken
 */
export function acquireClearingMarker({
  path,
  pidAlive,
}: {
  path: string;
  pidAlive: PidAlive;
}): Result<ClearingMarker, PrivateTermsLockRefusal> {
  markersThisProcess += 1;
  const marker = {
    path,
    token: `${String(process.pid)}-${String(markersThisProcess)}.${randomBytes(16).toString("hex")}`,
  };
  const candidate = mkdtempSync(`${path}.candidate-`);
  const state = { installed: false };
  try {
    writeFileSync(join(candidate, marker.token), `${String(process.pid)}\n`, { flag: "wx", mode: 0o600 });
    return contestMarker({ candidate, marker, pidAlive, state });
  } finally {
    if (!state.installed) {
      removeEntry({ path: candidate });
    }
  }
}
