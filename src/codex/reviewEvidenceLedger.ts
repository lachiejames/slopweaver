/**
 * A review answer whose evidence must account for every unit of what it judged, one line per unit: the contract a
 * property can carry so "I read all of it" is a checkable claim rather than an instruction.
 *
 * Why it exists: a review asked to list EVERY violation of a description still came back with one new finding per
 * pass over unchanged bytes, and nothing could tell an answer that read the whole description from one that stopped
 * at its first hit. Under a unit ledger the second is visible: a missing, repeated or invented unit makes the answer
 * INCOMPLETE, which is no verdict at all, rather than a BROKEN that cost a further pass to discover the rest.
 *
 * Three line shapes, chosen by the contract and never inferred from the text:
 *
 *     unit-verdict-v1   <unit id> ok
 *                       <unit id> broken <check 1-5> <why>
 *     per-check-v2      <unit id> 1:ok 2:ok 3:ok 4:ok 5:broken -- <why>
 *     six-check-v3      <unit id> 1:ok 2:ok 3:ok 4:ok 5:broken 6:ok -- <why>
 *
 * `six-check-v3` is `per-check-v2` over a property with six checks, held to exactly six in order.
 *
 *     sentence-audit-v4 <unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok            (as six-check-v3)
 *                       <unit id>#<n> facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok
 *
 * `sentence-audit-v4` (its sentence half in `./reviewEvidenceSentenceLine.ts`) adds a line for each sentence the
 * units file lists under a unit, `<unit id>#<n>`, answering the
 * four per-sentence rulings by name after counting the sentence's facts, zero for a fragment that claims nothing. The
 * lines must agree: `one-fact` is broken exactly when `facts` is above one, a broken `one-fact` breaks its unit's check 5, and a broken `mechanism-last`,
 * `taxonomy` or `arithmetic` (rulings check 6 holds) breaks its unit's check 6. Measured: three walkthrough comments
 * with unchanged bytes were all-ok in three passes and failed "one fact per sentence" in the fourth, because one `5:ok`
 * answered every sentence of the unit at once. A sentence line makes skipping a sentence INCOMPLETE, and a fact count
 * of two written beside `one-fact:ok` is refused rather than believed. It still cannot prove a count is right.
 *
 * `unit-verdict-v1` is one overall verdict per unit. Measured on five fresh passes over one description, every one a
 * complete v1 ledger: three units flipped `ok` to `broken` with byte-identical text between consecutive passes,
 * because once a pass had its first hits an `ok` cost nothing. `per-check-v2` asks each of the five checks of each
 * unit by name, in order, so a check left out, unknown or out of order fails to parse. One written `ok` but never
 * asked still reads `ok`: no grammar can tell, and only the prompt's audit frame guards that. It raises what one pass
 * finds; it does not make a reviewer's recall 1, so a later pass may still find more. In v1, `broken check 5 …` reads
 * the same as `broken 5 …`: two of three replayed description passes wrote the placeholder's word out, and refusing
 * that spelling turned a complete ledger into INCOMPLETE over a word the contract itself invited.
 *
 * The verdict must agree: BROKEN exactly when some line is broken. Units come from the packet
 * (`../outbound/github/descriptionReviewUnits.ts` writes them); this module knows nothing of descriptions, only ids.
 * Pure.
 */
import { err, ok, type Result } from "../lib/result.js";
import {
  type CheckStatus,
  isCheckStatus,
  isSentenceLedgerId,
  parseSentenceLine,
  SENTENCE_GRAMMAR,
  type SentenceLedgerLine,
  sentenceAgreementProblems,
} from "./reviewEvidenceSentenceLine.js";

/** One unit a ledger must name: only its id matters here. */
export interface ReviewEvidenceUnit {
  readonly id: string;
}

/**
 * Which grammar a ledger's lines are held to: one verdict per unit, one status per check per unit, or the six checks
 * per unit with the per-sentence rulings answered for each listed sentence.
 */
export type ReviewEvidenceLedgerShape = "unit-verdict-v1" | "per-check-v2" | "six-check-v3" | "sentence-audit-v4";

/** Every shape, for a reader decoding one from a stored request. */
export const REVIEW_EVIDENCE_LEDGER_SHAPES: readonly ReviewEvidenceLedgerShape[] = [
  "unit-verdict-v1",
  "per-check-v2",
  "six-check-v3",
  "sentence-audit-v4",
];

/** One ledger line, parsed. */
type ReviewEvidenceLedgerLine =
  | { readonly kind: "ok"; readonly unitId: string }
  | { readonly kind: "broken"; readonly unitId: string; readonly check: number; readonly why: string }
  | {
      readonly kind: "checked";
      readonly unitId: string;
      /** Checks 1 to n, in order: five under `per-check-v2`, six under `six-check-v3`. */
      readonly checks: readonly CheckStatus[];
      /** Why the unit is broken; null exactly when every check is ok. */
      readonly why: string | null;
    }
  | SentenceLedgerLine;

/** A ledger that names every unit exactly once and agrees with its verdict. */
export interface ReviewEvidenceLedger {
  readonly lines: readonly ReviewEvidenceLedgerLine[];
  /** How many units are broken on at least one check. */
  readonly brokenCount: number;
}

/** What a property's answer is held to beyond the shared review shape. */
export interface ReviewEvidenceContract {
  readonly kind: "unit-ledger";
  readonly lineShape: ReviewEvidenceLedgerShape;
  readonly units: readonly ReviewEvidenceUnit[];
}

/** One v1 line: an id, then `ok`, or `broken`, a check from 1 to 5 (optionally `check 5`) and a non-empty reason. */
const UNIT_VERDICT_LINE = /^(\S+) (?:(ok)|(broken) (?:check )?([1-5]) (\S.*))$/u;

/** One v2 line: an id, the five checks in order, each `ok` or `broken`, then optionally ` -- ` and a reason. */
const PER_CHECK_LINE = /^(\S+) 1:(ok|broken) 2:(ok|broken) 3:(ok|broken) 4:(ok|broken) 5:(ok|broken)(?: -- (\S.*))?$/u;

/** One v3 line: an id, the six checks in order, each `ok` or `broken`, then optionally ` -- ` and a reason. */
const SIX_CHECK_LINE =
  /^(\S+) 1:(ok|broken) 2:(ok|broken) 3:(ok|broken) 4:(ok|broken) 5:(ok|broken) 6:(ok|broken)(?: -- (\S.*))?$/u;

/**
 * The grammar a shape's lines are held to, as a refusal quotes it.
 *
 * @returns the grammar's one-line spelling
 */
export function ledgerGrammarOf({ lineShape }: { lineShape: ReviewEvidenceLedgerShape }): string {
  switch (lineShape) {
    case "unit-verdict-v1":
      return '"<unit id> ok" or "<unit id> broken <check 1-5> <why>"';
    case "per-check-v2":
      return '"<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok", with any check broken as "<n>:broken" and the line ending " -- <why>"';
    case "six-check-v3":
      return '"<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok", with any check broken as "<n>:broken" and the line ending " -- <why>"';
    case "sentence-audit-v4":
      return `${ledgerGrammarOf({ lineShape: "six-check-v3" })} for a unit, and ${SENTENCE_GRAMMAR} for a sentence`;
    default: {
      const unreachable: never = lineShape;
      return unreachable;
    }
  }
}

/**
 * Whether a unit's line carries a broken check. A sentence line is never counted on its own: a broken ruling must
 * break its unit's check too, which the consistency check holds, so the unit's line already counts it.
 */
function isBroken({ line }: { line: ReviewEvidenceLedgerLine }): boolean {
  if (line.kind === "checked") {
    return line.checks.includes("broken");
  }
  return line.kind === "broken";
}

/** One v4 line parsed: a sentence line for a sentence id, else a six-check unit line. */
function parseSentenceAuditLine({ line, number }: { line: string; number: number }): ReviewEvidenceLedgerLine | string {
  // `split` always yields at least one element, so the first is present even for a line with no space.
  const id = line.split(" ", 1)[0]!;
  if (isSentenceLedgerId({ id })) {
    return parseSentenceLine({ line, number });
  }
  return parseCheckedLine({ line, lineShape: "six-check-v3", number });
}

/** Every sentence line whose broken ruling its unit's line does not carry, as problems. */
function sentenceProblemsOf({ lines }: { lines: readonly ReviewEvidenceLedgerLine[] }): readonly string[] {
  const unitChecks = new Map(
    lines.flatMap((line) => (line.kind === "checked" ? [[line.unitId, line.checks] as const] : [])),
  );
  const sentences = lines.filter((line): line is SentenceLedgerLine => line.kind === "sentence");
  return sentenceAgreementProblems({ sentences, unitChecks });
}

/** One v1 line parsed, else the problem naming why it is not a ledger line. */
function parseUnitVerdictLine({ line, number }: { line: string; number: number }): ReviewEvidenceLedgerLine | string {
  const match = UNIT_VERDICT_LINE.exec(line);
  if (match === null) {
    return `ledger line ${String(number)} is not ${ledgerGrammarOf({ lineShape: "unit-verdict-v1" })}: ${JSON.stringify(line.slice(0, 120))}`;
  }
  const unitId = match[1]!;
  if (match[2] === "ok") {
    return { kind: "ok", unitId };
  }
  return { check: Number(match[4]), kind: "broken", unitId, why: match[5]! };
}

/**
 * One per-check line parsed under its shape, else the problem naming why it is not a ledger line or why its reason
 * does not fit.
 */
function parseCheckedLine({
  line,
  number,
  lineShape,
}: {
  line: string;
  number: number;
  lineShape: "per-check-v2" | "six-check-v3";
}): ReviewEvidenceLedgerLine | string {
  const count = lineShape === "per-check-v2" ? 5 : 6;
  const match = (lineShape === "per-check-v2" ? PER_CHECK_LINE : SIX_CHECK_LINE).exec(line);
  const quoted = JSON.stringify(line.slice(0, 120));
  const notALine = `ledger line ${String(number)} is not ${ledgerGrammarOf({ lineShape })}: ${quoted}`;
  if (match === null) {
    return notALine;
  }
  const statuses = match.slice(2, 2 + count);
  const checks = statuses.filter(isCheckStatus);
  if (checks.length !== count) {
    return notALine;
  }
  const why = match[2 + count];
  const broken = checks.includes("broken");
  if (broken && why === undefined) {
    return `ledger line ${String(number)} marks a check broken but gives no " -- <why>": ${quoted}`;
  }
  if (!broken && why !== undefined) {
    return `ledger line ${String(number)} marks every check ok but gives a reason: ${quoted}`;
  }
  if (why === undefined) {
    return { checks, kind: "checked", unitId: match[1]!, why: null };
  }
  return { checks, kind: "checked", unitId: match[1]!, why };
}

/** One ledger line parsed under its shape's grammar, else the problem naming why it is not one. */
function parseLedgerLine({
  line,
  lineShape,
  number,
}: {
  line: string;
  lineShape: ReviewEvidenceLedgerShape;
  number: number;
}): ReviewEvidenceLedgerLine | string {
  switch (lineShape) {
    case "unit-verdict-v1":
      return parseUnitVerdictLine({ line, number });
    case "per-check-v2":
    case "six-check-v3":
      return parseCheckedLine({ line, lineShape, number });
    case "sentence-audit-v4":
      return parseSentenceAuditLine({ line, number });
    default: {
      const unreachable: never = lineShape;
      return unreachable;
    }
  }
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
 * The evidence of an answer read as a unit ledger in the contract's shape: every line parsed, every unit named
 * exactly once, and the verdict agreeing with the broken lines. Every problem is reported, not the first.
 *
 * @param evidence the answer's evidence field
 * @param lineShape the grammar every line is held to
 * @param units the units the ledger must name
 * @param verdict the answer's verdict
 * @returns the ledger, or every reason the answer is INCOMPLETE
 */
export function parseReviewEvidenceLedger({
  evidence,
  lineShape,
  units,
  verdict,
}: {
  evidence: string;
  lineShape: ReviewEvidenceLedgerShape;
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
    const parsed = parseLedgerLine({ line, lineShape, number: index + 1 });
    if (typeof parsed === "string") {
      problems.push(parsed);
      return;
    }
    lines.push(parsed);
  });
  problems.push(...coverageProblems({ lines, units }));
  if (lineShape === "sentence-audit-v4") {
    problems.push(...sentenceProblemsOf({ lines }));
  }
  const brokenCount = lines.filter((line) => isBroken({ line })).length;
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
    lineShape: contract.lineShape,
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
