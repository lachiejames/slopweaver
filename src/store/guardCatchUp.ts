/**
 * The effectful half of the door's guard-phase catch-up: for a store whose journal is `current` and whose guard phase
 * reads behind this code, re-apply it when {@link ./guardCatchUpCore.guardCatchUpDecision} allows, read it back, and
 * print one line saying what happened. Whatever happens here, the door still opens: nothing in this file returns a
 * refusal, and nothing retries.
 */
import postgres from "postgres";

import { logger } from "#lib/logger.js";
import type { Result } from "#lib/result.js";

import type { StoreError } from "./errors.js";
import {
  guardAppliedLine,
  guardCatchUpDecision,
  guardFailedLine,
  guardJournalMovedLine,
  guardOwedLine,
  guardUnreadLine,
  stillBehindReason,
} from "./guardCatchUpCore.js";
import { declaredGuardTriggers, guardPhaseFindings, guardPhaseFingerprint, type LiveGuardPhase } from "./guardPhase.js";
import { readGuardPhase, readLandedGuardFingerprint } from "./guardPhaseStore.js";
import { LANDED_BASE_REF } from "./lifecycle.js";
import type { VerifyFinding } from "./lifecycleCore.js";
import { isLocalStoreUrl } from "./localStoreUrl.js";
import { applyGuardPhase, firstLineOf, postMigrationStatements } from "./migrate.js";

/** What the door's guard check did, so a test can assert it rather than read stderr. */
export type GuardCatchUpOutcome =
  | { readonly kind: "current" }
  | { readonly kind: "applied" | "owed" | "failed" | "journal-moved"; readonly line: string };

/**
 * The findings this code's guard phase has against a store.
 *
 * @param live what the store holds
 * @returns the receipt and trigger findings, empty when current
 */
function findingsAgainst({ live }: { live: LiveGuardPhase }): readonly VerifyFinding[] {
  return guardPhaseFindings({
    declared: declaredGuardTriggers(),
    expectedFingerprint: guardPhaseFingerprint({ statements: postMigrationStatements() }),
    live,
  });
}

/**
 * Read a store's guard phase back on a fresh connection, after a re-apply.
 *
 * @param url the connection string
 * @returns the findings still standing, or the read failure's message
 */
async function readBack({
  url,
}: {
  url: string;
}): Promise<{ findings: readonly VerifyFinding[] } | { failed: string }> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const live = await readGuardPhase({ sql });
    return live.isErr() ? { failed: live.error.message } : { findings: findingsAgainst({ live: live.value }) };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * Bring a behind guard phase current when that is safe, or say it is owed — then let the door open either way.
 *
 * @param url the connection string the door selected
 * @param cwd the tree the landed ref is read from
 * @param applied how many migrations the door read as recorded
 * @param live the guard phase the door just read
 * @param catchUp `false` for a dry run, which re-applies nothing
 * @param held whether the `stale-store` hatch is open, which re-applies nothing and still says so
 * @returns what was done; the line it printed, when it printed one
 */
async function catchUpGuardPhase({
  url,
  cwd,
  applied,
  live,
  catchUp,
  held,
}: {
  url: string;
  cwd: string;
  applied: number;
  live: LiveGuardPhase;
  catchUp: boolean;
  held: boolean;
}): Promise<GuardCatchUpOutcome> {
  const findings = findingsAgainst({ live });
  if (findings.length === 0) {
    return { kind: "current" };
  }
  const decision = guardCatchUpDecision({
    catchUp,
    held,
    expected: guardPhaseFingerprint({ statements: postMigrationStatements() }),
    landed: () => readLandedGuardFingerprint({ baseRef: LANDED_BASE_REF, cwd }),
    local: isLocalStoreUrl({ url }),
  });
  if (!decision.apply) {
    return say({ outcome: { kind: "owed", line: guardOwedLine({ findings, why: decision.why }) } });
  }
  const outcome = await applyGuardPhase({ applied, url });
  if (outcome.isErr()) {
    // A failed guard statement's message carries the whole statement after its reason; the first line is the reason.
    const reason = firstLineOf({ error: new Error(outcome.error.message) });
    return say({ outcome: { kind: "failed", line: guardFailedLine({ reason }) } });
  }
  if (outcome.value.kind === "journal-moved") {
    return say({
      outcome: { kind: "journal-moved", line: guardJournalMovedLine({ recorded: outcome.value.recorded }) },
    });
  }
  const after = await readBack({ url });
  if ("failed" in after) {
    return say({
      outcome: { kind: "failed", line: guardFailedLine({ reason: `the read-back failed: ${after.failed}` }) },
    });
  }
  if (after.findings.length > 0) {
    return say({
      outcome: { kind: "failed", line: guardFailedLine({ reason: stillBehindReason({ findings: after.findings }) }) },
    });
  }
  return say({ outcome: { kind: "applied", line: guardAppliedLine({ findings, guards: outcome.value.guards }) } });
}

/**
 * The door's guard step: given what the probe read of the guard phase, catch it up or say why not — or, when the read
 * itself failed, say that whether it is behind is unknown. Never a refusal: the door opens after this whatever it says.
 *
 * @param url the connection string the door selected
 * @param cwd the tree the landed ref is read from
 * @param applied how many migrations the door read as recorded
 * @param guard the probe's read of the guard phase
 * @param catchUp `false` for a dry run, which re-applies nothing
 * @param held whether the `stale-store` hatch is open, which re-applies nothing and still says so
 * @returns what was done
 */
export async function guardPhaseOrSay({
  url,
  cwd,
  applied,
  guard,
  catchUp,
  held,
}: {
  url: string;
  cwd: string;
  applied: number;
  guard: Result<LiveGuardPhase, StoreError>;
  catchUp: boolean;
  held: boolean;
}): Promise<GuardCatchUpOutcome> {
  if (guard.isErr()) {
    return say({ outcome: { kind: "failed", line: guardUnreadLine({ reason: guard.error.message }) } });
  }
  return catchUpGuardPhase({ applied, catchUp, cwd, held, live: guard.value, url });
}

/**
 * Print an outcome's line on stderr, the channel `./catchUp.ts` prints its caught-up line on, and return it.
 *
 * @param outcome the outcome whose line is printed
 * @returns the same outcome
 */
function say({ outcome }: { outcome: Extract<GuardCatchUpOutcome, { line: string }> }): GuardCatchUpOutcome {
  logger.error({ msg: outcome.line });
  return outcome;
}
