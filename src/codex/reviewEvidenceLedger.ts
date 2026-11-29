/**
 * A review answer whose evidence must account for every unit of what it judged, one line per unit: the contract a
 * property can carry so "I read all of it" is a checkable claim rather than an instruction.
 *
 * Why it exists: a review asked to list EVERY violation of a description still came back with one new finding per
 * pass over unchanged bytes, and nothing could tell an answer that read the whole description from one that stopped
 * at its first hit. Under a unit ledger the second is visible: a missing, repeated or invented unit makes the answer
 * INCOMPLETE, which is no verdict at all, rather than a BROKEN that cost a further pass to discover the rest.
 *
 * The ledger syntax, one line per unit, any order, an optional final newline and no blank line inside:
 *
 *     <unit id> ok
 *     <unit id> broken <check 1-5> <why>
 *
 * as in `body:7 broken 5 two facts in one sentence`. `broken check 5 …` reads the same: two of three replayed
 * description passes wrote the placeholder's word out on every broken line, and refusing that spelling turned a
 * complete ledger into INCOMPLETE over a word the contract itself invited.
 *
 * The verdict must agree: BROKEN exactly when some line is broken. Units come from the packet
 * (`../outbound/github/descriptionReviewUnits.ts` writes them); this module knows nothing of descriptions, only ids.
 * Pure.
 */
import { err, ok, type Result } from "../lib/result.js";

/** One unit a ledger must name: only its id matters here. */
export interface ReviewEvidenceUnit {
  readonly id: string;
}

/** One ledger line, parsed. */
type ReviewEvidenceLedgerLine =
  | { readonly kind: "ok"; readonly unitId: string }
  | { readonly kind: "broken"; readonly unitId: string; readonly check: number; readonly why: string };

/** A ledger that names every unit exactly once and agrees with its verdict. */
export interface ReviewEvidenceLedger {
  readonly lines: readonly ReviewEvidenceLedgerLine[];
  readonly brokenCount: number;
}

/** What a property's answer is held to beyond the shared review shape. */
export interface ReviewEvidenceContract {
  readonly kind: "unit-ledger";
  readonly units: readonly ReviewEvidenceUnit[];
}

/** One ledger line: an id, then `ok`, or `broken`, a check from 1 to 5 (optionally `check 5`) and a non-empty reason. */
const LEDGER_LINE = /^(\S+) (?:(ok)|(broken) (?:check )?([1-5]) (\S.*))$/u;

/** One line parsed, else the problem naming why it is not a ledger line. */
function parseLine({ line, number }: { line: string; number: number }): ReviewEvidenceLedgerLine | string {
  const match = LEDGER_LINE.exec(line);
  if (match === null) {
    return `ledger line ${String(number)} is not "<unit id> ok" or "<unit id> broken <check 1-5> <why>": ${JSON.stringify(line.slice(0, 120))}`;
  }
  const unitId = match[1]!;
  if (match[2] === "ok") {
    return { kind: "ok", unitId };
  }
  return { check: Number(match[4]), kind: "broken", unitId, why: match[5]! };
}

/** Every unit the lines repeat, invent or leave out, as problems. */
function coverageProblems({
  lines,
  units,
}: {
  lines: readonly ReviewEvidenceLedgerLine[];
  units: readonly ReviewEvidenceUnit[];
}): readonly string[] {
  const known = new Set(units.map((unit) => unit.id));
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const line of lines) {
    if (!known.has(line.unitId)) {
      problems.push(`the ledger names ${line.unitId}, which is not a unit in units.txt`);
    } else if (seen.has(line.unitId)) {
      problems.push(`the ledger names ${line.unitId} more than once`);
    }
    seen.add(line.unitId);
  }
  const missing = units.filter((unit) => !seen.has(unit.id)).map((unit) => unit.id);
  if (missing.length > 0) {
    problems.push(`the ledger leaves out ${String(missing.length)} unit(s): ${missing.join(", ")}`);
  }
  return problems;
}

/**
 * The evidence of an answer read as a unit ledger: every line parsed, every unit named exactly once, and the verdict
 * agreeing with the broken lines. Every problem is reported, not the first.
 *
 * @param evidence the answer's evidence field
 * @param units the units the ledger must name
 * @param verdict the answer's verdict
 * @returns the ledger, or every reason the answer is INCOMPLETE
 */
export function parseReviewEvidenceLedger({
  evidence,
  units,
  verdict,
}: {
  evidence: string;
  units: readonly ReviewEvidenceUnit[];
  verdict: "CLEAN" | "BROKEN";
}): Result<ReviewEvidenceLedger> {
  const problems: string[] = [];
  if (units.length === 0) {
    problems.push("the contract names no units, so no ledger can account for the review");
    return err(problems);
  }
  const text = evidence.endsWith("\n") ? evidence.slice(0, -1) : evidence;
  const lines: ReviewEvidenceLedgerLine[] = [];
  text.split("\n").forEach((line, index) => {
    const parsed = parseLine({ line, number: index + 1 });
    if (typeof parsed === "string") {
      problems.push(parsed);
      return;
    }
    lines.push(parsed);
  });
  problems.push(...coverageProblems({ lines, units }));
  const brokenCount = lines.filter((line) => line.kind === "broken").length;
  if (verdict === "BROKEN" && brokenCount === 0) {
    problems.push("verdict BROKEN, but no ledger line is broken");
  }
  if (verdict === "CLEAN" && brokenCount > 0) {
    problems.push(`verdict CLEAN, but ${String(brokenCount)} ledger line(s) are broken`);
  }
  if (problems.length > 0) {
    return err(problems);
  }
  return ok({ brokenCount, lines });
}

/**
 * Whether a validation failure is the ledger's, not the shared shape's: the one prefix every
 * {@link parseContractedReviewAnswer} ledger problem carries, so a pass can be classified INCOMPLETE rather than
 * invalid without re-parsing.
 */
export const INCOMPLETE_LEDGER_PREFIX = "INCOMPLETE: ";

/**
 * Hold an already-validated review answer to its contract.
 *
 * @param answer the evidence and verdict of an answer the shared review shape already accepted
 * @param contract the contract the property carries, or undefined for an ordinary property
 * @returns the answer's ledger, undefined for an ordinary property, or every ledger problem, each prefixed
 *   {@link INCOMPLETE_LEDGER_PREFIX}
 */
export function checkReviewEvidenceContract({
  answer,
  contract,
}: {
  answer: { readonly evidence: string; readonly verdict: "CLEAN" | "BROKEN" };
  contract: ReviewEvidenceContract | undefined;
}): Result<ReviewEvidenceLedger | undefined> {
  if (contract === undefined) {
    return ok(undefined);
  }
  return parseReviewEvidenceLedger({
    evidence: answer.evidence,
    units: contract.units,
    verdict: answer.verdict,
  }).mapErr((problems) => problems.map((problem) => `${INCOMPLETE_LEDGER_PREFIX}${problem}`));
}

/**
 * Whether a list of validation problems is a ledger's alone, which makes the answer INCOMPLETE rather than invalid.
 *
 * @returns true when there is at least one problem and every one is a ledger problem
 */
export function isIncompleteLedger({ problems }: { problems: readonly string[] }): boolean {
  return problems.length > 0 && problems.every((problem) => problem.startsWith(INCOMPLETE_LEDGER_PREFIX));
}
