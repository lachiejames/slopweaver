/**
 * The successor claim's file, `sessions/supervisor-successor-claim.json` — the effectful half of `./successorClaim.ts`.
 * Owner-only like the pin record beside it, and replaced rather than appended: one claim names the one candidate.
 */
import { err, ok, type Result } from "#lib/result.js";
import { isAbsentError, nonBlockingFileBytes } from "../lib/presentFile.js";
import { writeFileAtomic } from "../lib/writeAtomic.js";
import { stateHomePaths } from "../stateHome.js";
import { acquireSupervisorPinLock } from "./pinLock.js";
import { type AppSuccessorClaim, parseAppSuccessorClaim } from "./successorClaim.js";

/** Owner-only permissions, matching the pin record's (`../sessions/supervisorPinStore.ts`). */
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** What the claim file holds: nothing, one claim, or why what is there is not trusted. */
export type SuccessorClaimDisposition =
  | { readonly kind: "absent" }
  | { readonly kind: "claim"; readonly claim: AppSuccessorClaim }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * Read the claim strictly, telling a missing file apart from one that will not read or parse.
 *
 * @param home the state home
 * @returns absent, the claim, or why the file is not trusted
 */
export function readSuccessorClaim({ home }: { home: string }): SuccessorClaimDisposition {
  const path = stateHomePaths({ home }).supervisorSuccessorClaimJson;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(nonBlockingFileBytes({ path }));
  } catch (cause) {
    if (isAbsentError({ error: cause, path })) {
      return { kind: "absent" };
    }
    return { kind: "unreadable", why: `the successor claim would not read: ${String(cause)}` };
  }
  const claim = parseAppSuccessorClaim({ text });
  if (claim === undefined) {
    return { kind: "unreadable", why: "the successor claim does not parse as one claim" };
  }
  return { claim, kind: "claim" };
}

/** Why a claim did not write: the pin lock was held, or the file itself would not write. */
export type SuccessorClaimWriteError =
  | { readonly code: "CLAIM_LOCK_HELD"; readonly message: string }
  | { readonly code: "CLAIM_WRITE_FAILED"; readonly message: string };

/** The constructors for {@link SuccessorClaimWriteError}. */
const SuccessorClaimErrors = {
  lockHeld: ({ why }: { why: string }): SuccessorClaimWriteError => ({
    code: "CLAIM_LOCK_HELD",
    message: `the supervisor-pin lock is held, so the claim cannot change mid-takeover: ${why}`,
  }),
  writeFailed: ({ path, cause }: { path: string; cause: unknown }): SuccessorClaimWriteError => ({
    code: "CLAIM_WRITE_FAILED",
    message: `the successor claim would not write to ${path}: ${String(cause)}`,
  }),
} as const;

/**
 * Record a claim, replacing any earlier one, under the supervisor-pin lock: `cmux takeover --to` re-reads the claim
 * under that same lock before it writes anything, so a claim can never change between that read and the move. The
 * atomic write creates the owner-only `sessions/` directory itself.
 *
 * @param claim the claim to write
 * @param home the state home
 * @returns ok, or why the claim did not write
 */
export function writeSuccessorClaim({
  claim,
  home,
}: {
  claim: AppSuccessorClaim;
  home: string;
}): Result<void, SuccessorClaimWriteError> {
  const lock = acquireSupervisorPinLock({ home, nowIso: new Date().toISOString() });
  if (lock.isErr()) {
    return err(SuccessorClaimErrors.lockHeld({ why: lock.error.message }));
  }
  const path = stateHomePaths({ home }).supervisorSuccessorClaimJson;
  try {
    writeFileAtomic({
      contents: `${JSON.stringify(claim, null, 2)}\n`,
      dirMode: DIR_MODE,
      fileMode: FILE_MODE,
      path,
    });
    return ok(undefined);
  } catch (cause) {
    return err(SuccessorClaimErrors.writeFailed({ cause, path }));
  } finally {
    lock.value.release();
  }
}
