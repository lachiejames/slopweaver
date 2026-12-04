/**
 * The sentence half of a `sentence-audit-v4` ledger (`./reviewEvidenceLedger.ts`): one line per sentence the units file
 * lists under a unit, `<unit id>#<n>`, giving the sentence's fact count and then the four per-sentence rulings by name.
 *
 *     <unit id>#<n> facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok
 *     <unit id>#<n> facts:0 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok
 *     <unit id>#<n> facts:2 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- <why>
 *
 * A line must agree with itself and with its unit. `one-fact` is broken exactly when `facts` is above one. A broken
 * `one-fact` breaks its unit's check 5, and a broken `mechanism-last`, `taxonomy` or `arithmetic` breaks its unit's
 * check 6. A fact count of two written beside `one-fact:ok` is refused rather than believed. Nothing here can prove a
 * count is right. Pure.
 *
 * A count of zero is the honest answer for a fragment the packet's split lists but which claims nothing, such as a fold
 * label (`Re-run`) or a Not-checked item's subject. Three passes over one description answered such fragments
 * `facts:0`, and a grammar that began at one read each of those lines as missing, so a pass the reviewer answered
 * CLEAN recorded no verdict. A zero is kept as written, never read as one, so a sentence miscounted as zero stays
 * visible in the ledger rather than passing silently.
 */

/** One check's or ruling's status. */
export type CheckStatus = "ok" | "broken";

/**
 * Whether a captured group is a check's answer. A predicate, so TS1230 rules out destructuring.
 *
 * @returns true for `ok` or `broken`
 */
export function isCheckStatus(value: string | undefined): value is CheckStatus {
  return value === "ok" || value === "broken";
}

/** The four per-sentence rulings a sentence line answers, in order. */
const SENTENCE_RULING_KEYS = ["one-fact", "mechanism-last", "taxonomy", "arithmetic"] as const;

/** One per-sentence ruling's key. */
type SentenceRulingKey = (typeof SENTENCE_RULING_KEYS)[number];

/** The unit check a broken per-sentence ruling breaks: its own words (5), or its place in the description (6). */
const SENTENCE_RULING_CHECK: Readonly<Record<SentenceRulingKey, 5 | 6>> = {
  arithmetic: 6,
  "mechanism-last": 6,
  "one-fact": 5,
  taxonomy: 6,
};

/** A sentence's id: its unit's id, `#`, then a 1-based index. */
const SENTENCE_ID = /^(\S+)#[1-9][0-9]*$/u;

/** One sentence line: the id, a fact count, the four rulings in order, then optionally ` -- ` and a reason. */
const SENTENCE_LINE =
  /^(\S+#[1-9][0-9]*) facts:(0|[1-9][0-9]*) one-fact:(ok|broken) mechanism-last:(ok|broken) taxonomy:(ok|broken) arithmetic:(ok|broken)(?: -- (\S.*))?$/u;

/** How a refusal spells the sentence line's grammar. */
export const SENTENCE_GRAMMAR =
  '"<unit id>#<n> facts:<count> one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok", with any ruling broken as "<ruling>:broken" and the line ending " -- <why>"';

/** One sentence line, parsed. */
export interface SentenceLedgerLine {
  readonly kind: "sentence";
  /** The sentence's own id, `<unit id>#<n>`. */
  readonly unitId: string;
  /** The unit the sentence sits in. */
  readonly parentId: string;
  /** How many facts the reviewer counted in the sentence: zero for a fragment that claims nothing. */
  readonly facts: number;
  /** Each per-sentence ruling's status, by key. */
  readonly rulings: Readonly<Record<SentenceRulingKey, CheckStatus>>;
  /** Why a ruling is broken; null exactly when every ruling is ok. */
  readonly why: string | null;
}

/**
 * Whether a ledger line's leading id names a sentence rather than a unit.
 *
 * @param id the line's first space-separated token
 * @returns true for `<unit id>#<n>`
 */
export function isSentenceLedgerId({ id }: { id: string }): boolean {
  return SENTENCE_ID.test(id);
}

/**
 * One sentence line parsed, else the problem naming why it is not one or why its parts disagree.
 *
 * @param line the ledger line's text
 * @param number its 1-based position in the evidence, for the problem's wording
 * @returns the parsed line, or the one problem it carries
 */
export function parseSentenceLine({ line, number }: { line: string; number: number }): SentenceLedgerLine | string {
  const match = SENTENCE_LINE.exec(line);
  const quoted = JSON.stringify(line.slice(0, 120));
  if (match === null) {
    return `ledger line ${String(number)} is not ${SENTENCE_GRAMMAR}: ${quoted}`;
  }
  const [oneFact, mechanismLast, taxonomy, arithmetic] = match.slice(3, 7);
  if (
    !isCheckStatus(oneFact) ||
    !isCheckStatus(mechanismLast) ||
    !isCheckStatus(taxonomy) ||
    !isCheckStatus(arithmetic)
  ) {
    return `ledger line ${String(number)} is not ${SENTENCE_GRAMMAR}: ${quoted}`;
  }
  const rulings: Record<SentenceRulingKey, CheckStatus> = {
    arithmetic,
    "mechanism-last": mechanismLast,
    "one-fact": oneFact,
    taxonomy,
  };
  const facts = Number(match[2]);
  const why = match[7];
  const broken = SENTENCE_RULING_KEYS.some((key) => rulings[key] === "broken");
  if (facts > 1 !== (rulings["one-fact"] === "broken")) {
    return `ledger line ${String(number)} counts ${String(facts)} fact(s) but marks one-fact ${rulings["one-fact"]}; one-fact is broken exactly when a sentence states more than one fact: ${quoted}`;
  }
  if (broken && why === undefined) {
    return `ledger line ${String(number)} marks a ruling broken but gives no " -- <why>": ${quoted}`;
  }
  if (!broken && why !== undefined) {
    return `ledger line ${String(number)} marks every ruling ok but gives a reason: ${quoted}`;
  }
  const unitId = match[1]!;
  const parentId = SENTENCE_ID.exec(unitId)![1]!;
  if (why === undefined) {
    return { facts, kind: "sentence", parentId, rulings, unitId, why: null };
  }
  return { facts, kind: "sentence", parentId, rulings, unitId, why };
}

/**
 * Every sentence line whose broken ruling its unit's line does not carry as a broken check: a broken `one-fact`
 * breaks check 5, and a broken `mechanism-last`, `taxonomy` or `arithmetic` breaks check 6.
 *
 * @param sentences the ledger's sentence lines
 * @param unitChecks each unit line's checks, by unit id
 * @returns one problem per disagreement, and one per sentence whose unit has no line
 */
export function sentenceAgreementProblems({
  sentences,
  unitChecks,
}: {
  sentences: readonly SentenceLedgerLine[];
  unitChecks: ReadonlyMap<string, readonly CheckStatus[]>;
}): readonly string[] {
  return sentences.flatMap((line): string[] => {
    const checks = unitChecks.get(line.parentId);
    if (checks === undefined) {
      return [`the ledger answers ${line.unitId} but gives its unit ${line.parentId} no line`];
    }
    return SENTENCE_RULING_KEYS.filter((key) => line.rulings[key] === "broken")
      .filter((key) => checks[SENTENCE_RULING_CHECK[key] - 1] !== "broken")
      .map(
        (key) =>
          `${line.unitId} breaks ${key}, but ${line.parentId} does not mark check ${String(SENTENCE_RULING_CHECK[key])} broken`,
      );
  });
}
