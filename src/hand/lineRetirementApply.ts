/**
 * The effectful half of `hand line-retire`: read the register once, scan it with the digest of the lines it came from,
 * then plan (`./lineRetirement.ts`) — and, on apply, record the retirements under the register's own write lock.
 *
 * The register's lines are never changed. The apply re-checks the digest the preview printed UNDER the lock, so a line
 * appended between the two refuses rather than being judged against a plan made over different lines, and it reads
 * the register as it would stand with the retirements through the ordinary reader to prove each retired line leaves
 * `unparsed` — before anything is written, so a retirement the reader would not honour is never recorded.
 */
import { err, ok, type Result } from "../lib/result.js";
import { safeJsonStringify } from "../lib/safeJson.js";
import { type LineRetireError, LineRetireErrors } from "./lineRetireErrors.js";
import {
  buildLineRetirement,
  type LineRetirement,
  parseLineRetirement,
  planUnreadableLineRetirements,
  type RetirementPlan,
} from "./lineRetirement.js";
import { skippedLines } from "./postingChecks.js";
import type { HandRegisterPort, HandRegisterWrite } from "./registerPort.js";
import { handRowsReadOf, type StoredHandRegister, storedRegisterScan } from "./storedRegister.js";

/** What a preview found: the digest it was made over, and the plan. */
export interface LineRetirePreview {
  readonly sourceSha256: string;
  readonly plan: RetirementPlan;
}

/** What an apply wrote. */
export interface LineRetireApplied {
  readonly written: readonly LineRetirement[];
  readonly plan: RetirementPlan;
  /** How many lines the ordinary reader still skips after the retirements. */
  readonly unparsedAfter: number;
}

/**
 * The preview over one read of the register. Pure.
 *
 * @param stored the register
 * @returns the digest and the plan
 */
export function previewOf({ stored }: { stored: StoredHandRegister }): LineRetirePreview {
  const scan = storedRegisterScan({ stored });
  const retirements = stored.retirements.flatMap((text) => {
    const retirement = parseLineRetirement({ text });
    return retirement === undefined ? [] : [retirement];
  });
  return {
    plan: planUnreadableLineRetirements({ lines: scan.lines, retirements }),
    sourceSha256: scan.sourceSha256,
  };
}

/**
 * Preview the retirements: what is eligible, what is refused and why, and the digest to apply against.
 *
 * @param home the state home whose store is read
 * @param register the register's door
 * @returns the preview, or the refusal
 */
export async function previewLineRetirements({
  home,
  register,
}: {
  home: string;
  register: HandRegisterPort;
}): Promise<Result<LineRetirePreview, LineRetireError>> {
  const read = await register.read({ home });
  if (read.isErr()) {
    return err(LineRetireErrors.registerUnreadable({ cause: read.error.message }));
  }
  return ok(previewOf({ stored: read.value }));
}

/**
 * The apply's decision, against the register as the lock holds it. Pure.
 *
 * @param stored the register as the lock holds it
 * @param nowIso the instant each retirement records
 * @param sourceSha256 the digest the preview printed
 * @param reason the operator's reason
 * @param bySession the session recording it, when known
 * @returns the retirements to record and the receipt, or the refusal
 */
export function decideLineRetirements({
  stored,
  nowIso,
  sourceSha256,
  reason,
  bySession,
}: {
  stored: StoredHandRegister;
  nowIso: string;
  sourceSha256: string;
  reason: string;
  bySession: string | null;
}): Result<HandRegisterWrite<LineRetireApplied>, LineRetireError> {
  const preview = previewOf({ stored });
  if (preview.sourceSha256 !== sourceSha256) {
    return err(LineRetireErrors.sourceChanged({ actual: preview.sourceSha256, expected: sourceSha256 }));
  }
  const { plan } = preview;
  if (plan.eligible.length === 0) {
    return err(LineRetireErrors.nothingEligible());
  }
  const written = plan.eligible.map((candidate) =>
    buildLineRetirement({ bySession, candidate, reason, retiredIso: nowIso, sourceSha256 }),
  );
  const retirements = written.map((row) => safeJsonStringify({ label: "a hand-step line retirement", value: row }));
  const after = handRowsReadOf({ stored: { ...stored, retirements: [...stored.retirements, ...retirements] } });
  const stillSkipped = new Set(skippedLines({ unparsed: after.unparsed }));
  const persisting = written.map((row) => row.lineNumber).filter((lineNumber) => stillSkipped.has(lineNumber));
  if (persisting.length > 0) {
    return err(LineRetireErrors.gapPersists({ lineNumbers: persisting }));
  }
  return ok({ answer: { plan, unparsedAfter: after.unparsed.length, written }, lines: [], retirements });
}

/**
 * Record every eligible retirement, against the digest a preview printed.
 *
 * @param home the state home whose store is written
 * @param register the register's door
 * @param nowIso the instant each retirement records
 * @param sourceSha256 the digest the preview printed
 * @param reason the operator's reason
 * @param bySession the session recording it, when known
 * @returns what was written, or the refusal
 */
export async function applyLineRetirements({
  home,
  register,
  nowIso,
  sourceSha256,
  reason,
  bySession,
}: {
  home: string;
  register: HandRegisterPort;
  nowIso: string;
  sourceSha256: string;
  reason: string;
  bySession: string | null;
}): Promise<Result<LineRetireApplied, LineRetireError>> {
  const applied = await register.commit({
    decide: (stored) => decideLineRetirements({ bySession, nowIso, reason, sourceSha256, stored }),
    home,
  });
  return applied.mapErr((error) =>
    isLineRetireError(error) ? error : LineRetireErrors.registerUnreadable({ cause: error.message }),
  );
}

/** The line-retire codes, so a register refusal and the decision's own are told apart — no hand-step code shares one. */
const LINE_RETIRE_CODES: ReadonlySet<string> = new Set([
  "REGISTER_UNREADABLE",
  "SOURCE_CHANGED",
  "NOTHING_ELIGIBLE",
  "GAP_PERSISTS",
]);

/** Whether an error is one of this verb's own rather than the register's. */
function isLineRetireError(error: { readonly code: string }): error is LineRetireError {
  return LINE_RETIRE_CODES.has(error.code);
}
