/**
 * The pure half of the door's guard-phase catch-up (`./guardCatchUp.ts`): whether a store whose migration journal is
 * current but whose guard phase is behind this code may have the phase re-applied, and the one line each outcome
 * prints.
 *
 * **The door never refuses on a behind guard phase.** A refusal at the door is what bricked every store verb and so
 * every session boot after a migration landed with nothing pushing the store (`./client.ts` `connectStore`), and a
 * behind guard phase leaves every column a query names in place. So the door either re-applies it, when that is as
 * safe as the migration catch-up it sits beside, or opens and prints one line naming `slopweaver store push`.
 *
 * Re-applying is allowed only when the store is on this machine, this is not a dry run, the `stale-store` hatch is
 * closed (open, the line is still printed: unchanged is not silent), and the fingerprint the
 * landed ref declares equals the running code's: a branch's unlanded guard statements, or an installed tree older
 * than the landed ref, never reach the shared local store unasked.
 */
import type { VerifyFinding } from "./lifecycleCore.js";

/** What the landed ref's fingerprint read gave. */
export type LandedFingerprintRead =
  | { readonly baseRef: string; readonly fingerprint: string }
  | { readonly baseRef: string; readonly unreadable: string };

/** Whether to re-apply the guard phase, or why not. */
export type GuardCatchUpDecision = { readonly apply: true } | { readonly apply: false; readonly why: string };

/** How much of a fingerprint a line shows: the tag and twelve hex digits, enough to tell two apart. */
const FINGERPRINT_PREFIX = 19;

/**
 * Decide whether the door may re-apply a behind guard phase.
 *
 * @param catchUp `false` for a dry run, which promises to change nothing
 * @param held whether the `stale-store` hatch is open, which opens the store unchanged
 * @param local whether the store is on this machine
 * @param expected the running code's guard-phase fingerprint
 * @param landed what the landed ref declares, read only when the other conditions hold (a thunk, so a dry run, an
 *   open hatch or a remote store costs no git read)
 * @returns apply, or the reason not to
 */
export function guardCatchUpDecision({
  catchUp,
  held,
  local,
  expected,
  landed,
}: {
  catchUp: boolean;
  held: boolean;
  local: boolean;
  expected: string;
  landed: () => LandedFingerprintRead;
}): GuardCatchUpDecision {
  if (!catchUp) {
    return { apply: false, why: "this is a dry run, which changes nothing" };
  }
  if (held) {
    return { apply: false, why: "the stale-store hatch is open, which opens the store unchanged" };
  }
  if (!local) {
    return { apply: false, why: "the store is not on this machine" };
  }
  const read = landed();
  if ("unreadable" in read) {
    return {
      apply: false,
      why: `the guard-phase fingerprint on ${read.baseRef} could not be read (${read.unreadable}), so this code's has not been seen to land`,
    };
  }
  if (read.fingerprint !== expected) {
    return {
      apply: false,
      why: `this code's guard phase (${expected.slice(0, FINGERPRINT_PREFIX)}…) is not the one on ${read.baseRef} (${read.fingerprint.slice(0, FINGERPRINT_PREFIX)}…)`,
    };
  }
  return { apply: true };
}

/**
 * The findings, said in one clause: how many, and the first.
 *
 * @param findings the guard and trigger findings
 * @returns e.g. `21 finding(s), first: trigger "…" is declared and absent; …`
 */
function findingsClause({ findings }: { findings: readonly VerifyFinding[] }): string {
  const first = findings[0];
  return first === undefined ? "0 finding(s)" : `${String(findings.length)} finding(s), first: ${first.message}`;
}

/**
 * The line for a behind guard phase the door did not re-apply.
 *
 * @param findings why the guard phase reads behind
 * @param why why it was not re-applied
 * @returns one line naming `slopweaver store push`
 */
export function guardOwedLine({ findings, why }: { findings: readonly VerifyFinding[]; why: string }): string {
  return `store: the guard phase is behind this code (${findingsClause({ findings })}) and was not re-applied, because ${why}; run \`slopweaver store push\``;
}

/**
 * The line for a guard phase the door re-applied and read back clean.
 *
 * @param findings what read behind before the re-apply
 * @param guards how many guard statements ran
 * @returns one line
 */
export function guardAppliedLine({ findings, guards }: { findings: readonly VerifyFinding[]; guards: number }): string {
  return `store: re-applied the guard phase (${String(guards)} statement(s)), which was behind this code with ${String(findings.length)} finding(s)`;
}

/**
 * The line for a re-apply that failed, or that read back behind.
 *
 * @param reason the failure, or the findings still standing
 * @returns one line naming `slopweaver store push`
 */
export function guardFailedLine({ reason }: { reason: string }): string {
  return `store: re-applying the guard phase did not bring it current (${reason}); run \`slopweaver store push\``;
}

/**
 * The line for a re-apply skipped because another verb recorded a migration while this one waited on the lock.
 *
 * @param recorded how many migrations were recorded when the lock was taken
 * @returns one line
 */
export function guardJournalMovedLine({ recorded }: { recorded: number }): string {
  return `store: the guard phase was not re-applied, because the store recorded a migration while this verb waited (${String(recorded)} now recorded); the next verb reads it again`;
}

/**
 * The line for a guard phase that could not be read at all.
 *
 * @param reason the read failure's message, which already says it could not read the guard phase
 * @returns one line naming `slopweaver store verify`
 */
export function guardUnreadLine({ reason }: { reason: string }): string {
  return `store: ${reason}, so whether the guard phase is behind this code is unknown; \`slopweaver store verify\` reads it`;
}

/**
 * The findings left after a re-apply, said as a failure reason.
 *
 * @param findings the guard and trigger findings read back after the re-apply
 * @returns the reason clause
 */
export function stillBehindReason({ findings }: { findings: readonly VerifyFinding[] }): string {
  return `read back with ${findingsClause({ findings })}`;
}
