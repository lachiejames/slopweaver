/**
 * Which loosened rows a pull request may land, given the bump records in the home — the pure half of the landing
 * read (`./baselineBumpWitnessRun.ts` resolves every git and ledger fact first, then asks this).
 *
 * ## Coverage per ROW, not a witness for every record
 *
 * The store is append-only and shared by every branch, so it holds abandoned attempts: a record declared against
 * an earlier base, a record whose reason was wrong and was re-declared, a subset of what a later change loosens.
 * A pull request clears when EVERY row it loosens is declared by at least one ELIGIBLE record that has a
 * qualifying Codex witness on this head, and every eligible record a CURRENT, unretired BROKEN review contradicts
 * has each row it declares covered that way too. Requiring every applicable record to be witnessed would let one
 * abandoned record hold every later change that happens to loosen the same rows; it buys no safety, since an
 * unwitnessed record covers nothing.
 *
 * A multi-row record is witnessed as a whole or not at all: its claim names every row, so one witness answers for
 * all of them, and an unwitnessed one covers none.
 *
 * ## A BROKEN review is set aside only by a CLEAN one covering every row it declares
 *
 * Rows carry no author, and a policy-file row is always `<file> policy null -> null`, so a record another branch
 * declared weeks ago applies to every later change touching that file. Its witness command, run on this pull
 * request's head, rightly comes back BROKEN — its reason describes the other change — and that review is CURRENT
 * here. Refusing on it whatever else stands would hold the pull request forever, with no acknowledgement and no
 * hatch, while a record of its own already carries a reason Codex judged justified on this exact diff.
 *
 * So a contradicted record refuses while ANY row it declares is left without an eligible record witnessed CLEAN on
 * this head, and is SET ASIDE once every one has one ({@link setAsideLines} names both records and both passes,
 * and the landing verbs print and journal them). Whose record it is plays no part: reconstructing which branch a
 * record belongs to from reflogs had too many unknowns to fail closed on. The promise kept is the guard's own —
 * every loosened row is covered by a reason Codex judged justified on this diff. The stated residue, ruled by the
 * supervisor chair: an author whose record was judged BROKEN may declare another over the same rows with a
 * different reason, and it lands if THAT reason is witnessed CLEAN on this diff. The per-run witness cap and the
 * chair's `codex extend` bound how many readings that can buy.
 *
 * ## Which records count
 *
 * - **Applicable**: every row it declares is a row this change loosens ({@link recordApplies}). One that declares
 *   anything else is history, and inert.
 * - **Eligible**: applicable, anchored (its base is main's or an ancestor main holds), reproduced against its own
 *   base when that is older, and every `widening` row it declares names a file this change leaves untouched. An
 *   applicable record that fails one of these covers nothing, and the refusal names why when a row it declares is
 *   left uncovered.
 */

import { type BumpRow, provenUnchanged, rowKey } from "../devLint/baselineBump.js";
import type { Loosening } from "../devLint/baselineRegistry.js";
import { type UnwitnessedManifest, unwitnessedDetail } from "./baselineBumpWitness.js";
import type { BumpRecord } from "./bumpRecordStore.js";

/**
 * Whether every row a record declares is one the change loosened. Pure.
 *
 * @param record the bump record
 * @param loosenedKeys the change's loosenings, by {@link rowKey}
 * @returns `true` when the record declares nothing the change does not loosen
 */
export function recordApplies({
  record,
  loosenedKeys,
}: {
  record: BumpRecord;
  loosenedKeys: ReadonlySet<string>;
}): boolean {
  return record.manifest.loosenings.every((row) => loosenedKeys.has(rowKey({ row })));
}

/**
 * The lines naming each `widening` row a record declares on a file the change touches — a claim the change
 * disproves, so the record covers nothing. Pure.
 *
 * @param record the bump record
 * @param changedPaths every path the change touched against main
 * @returns one line per disproved row; empty when every widening row holds
 */
export function unprovenWideningLines({
  record,
  changedPaths,
}: {
  record: BumpRecord;
  changedPaths: ReadonlySet<string>;
}): readonly string[] {
  return record.manifest.loosenings
    .filter((row: BumpRow) => row.cause === "widening" && !provenUnchanged({ changedPaths, entry: row.entry }))
    .map(
      (row) =>
        `  ${record.path}: declares ${row.file} ${row.entry} as widening, but the change touches the file it ` +
        "names, so this record cannot cover the row",
    );
}

/** One applicable record as the landing read resolved it. */
export interface JudgedRecord {
  readonly record: BumpRecord;
  /** Why it covers nothing — its own-base mismatch or a disproved widening row; empty when it is eligible. */
  readonly ineligible: readonly string[];
  /**
   * The witness verdict for an eligible record: `witnessed` with the CLEAN pass that witnessed it on this head, or
   * the detail line naming what was found instead and every CURRENT BROKEN pass that contradicts it. `undefined`
   * for an ineligible one, which is never asked.
   */
  readonly witness:
    | { readonly kind: "witnessed"; readonly by: string }
    | { readonly kind: "unwitnessed"; readonly detail: string; readonly contradictedBy: readonly string[] }
    | undefined;
}

/**
 * Resolve each placed record against the witness read: an ineligible one is never asked, and an eligible one is
 * witnessed only when the read found no fault in it AND named the CLEAN pass that witnessed it — a witnessed record
 * with no such pass is an unknown, so it is read as unwitnessed and covers nothing. Pure.
 *
 * @param placed every applicable record that is not inert, with why it covers nothing
 * @param unwitnessed the eligible records the witness read found unwitnessed, keyed by record path
 * @param cleanWitnesses the CLEAN pass witnessing each eligible record on this head, keyed by record path
 * @returns the records as {@link coverageRefusalLines} and {@link setAsideLines} judge them
 */
export function judgeRecords({
  placed,
  unwitnessed,
  cleanWitnesses,
}: {
  placed: readonly { readonly record: BumpRecord; readonly ineligible: readonly string[] }[];
  unwitnessed: ReadonlyMap<string, UnwitnessedManifest>;
  cleanWitnesses: ReadonlyMap<string, string>;
}): readonly JudgedRecord[] {
  return placed.map(({ ineligible, record }): JudgedRecord => {
    if (ineligible.length > 0) {
      return { ineligible, record, witness: undefined };
    }
    const found = unwitnessed.get(record.path);
    const by = cleanWitnesses.get(record.path);
    if (found === undefined && by !== undefined) {
      return { ineligible, record, witness: { by, kind: "witnessed" } };
    }
    if (found === undefined) {
      const detail = `${record.path}: its witness read named no CLEAN pass, so it covers nothing`;
      return { ineligible, record, witness: { contradictedBy: [], detail, kind: "unwitnessed" } };
    }
    const detail = unwitnessedDetail({ unwitnessed: found });
    return { ineligible, record, witness: { contradictedBy: found.contradictedBy, detail, kind: "unwitnessed" } };
  });
}

/** Every loosened row a record declares, by {@link rowKey}. */
const keysOf = ({ one }: { one: JudgedRecord }): readonly string[] =>
  one.record.manifest.loosenings.map((row) => rowKey({ row }));

/** The records that cover rows — eligible, and witnessed CLEAN on this head — each with the pass that witnessed it. */
const coveringRecords = ({
  judged,
}: {
  judged: readonly JudgedRecord[];
}): readonly { readonly one: JudgedRecord; readonly by: string }[] =>
  judged.flatMap((one) =>
    one.ineligible.length === 0 && one.witness?.kind === "witnessed" ? [{ by: one.witness.by, one }] : [],
  );

/** Whether a record is contradicted by a CURRENT BROKEN review. */
const isContradicted = ({ one }: { one: JudgedRecord }): boolean =>
  one.witness?.kind === "unwitnessed" && one.witness.contradictedBy.length > 0;

/**
 * Render one uncovered row. Pure.
 *
 * @param row the loosening
 * @param declared whether any applicable record declares it at all
 * @returns the indented line
 */
function uncoveredLine({ row, declared }: { row: Loosening; declared: boolean }): string {
  const why = declared
    ? "no applicable store bump record declaring it has a qualifying Codex witness"
    : "no applicable store bump record declares this loosening";
  return `  ${row.file} ${row.entry}: ${String(row.from)} -> ${String(row.to)} (${why})`;
}

/**
 * Every line the landing refuses on, or none when the change may land. Pure.
 *
 * Ordered: each eligible record a CURRENT BROKEN review contradicts while a row it declares has no CLEAN-witnessed
 * cover, then each uncovered row in the order the comparison computed it, then — once each, in record order — why
 * every applicable record declaring an uncovered row could not cover it.
 *
 * @param loosened every row the change loosened against main
 * @param judged every applicable record, resolved
 * @returns the indented refusal lines; empty when every row, and every row a contradicted record declares, is covered
 */
export function coverageRefusalLines({
  loosened,
  judged,
}: {
  loosened: readonly Loosening[];
  judged: readonly JudgedRecord[];
}): readonly string[] {
  const covering = new Set(coveringRecords({ judged }).flatMap(({ one }) => keysOf({ one })));
  const contradicted = judged.flatMap((one) =>
    one.witness?.kind === "unwitnessed" && isContradicted({ one }) && keysOf({ one }).some((key) => !covering.has(key))
      ? [`  ${one.witness.detail}`]
      : [],
  );
  const declaring = new Set(judged.flatMap((one) => keysOf({ one })));
  const uncovered = loosened.filter((row) => !covering.has(rowKey({ row })));
  const uncoveredKeys = new Set(uncovered.map((row) => rowKey({ row })));
  const reasons = judged
    .filter((one) => keysOf({ one }).some((key) => uncoveredKeys.has(key)))
    .flatMap((one) => {
      if (one.ineligible.length > 0) {
        return one.ineligible;
      }
      return one.witness?.kind === "unwitnessed" && !isContradicted({ one }) ? [`  ${one.witness.detail}`] : [];
    });
  return [
    ...contradicted,
    ...uncovered.map((row) => uncoveredLine({ declared: declaring.has(rowKey({ row })), row })),
    ...reasons,
  ];
}

/**
 * One line per CURRENT BROKEN review a landing sets aside, naming the contradicted record and its BROKEN passes,
 * then every CLEAN-witnessed record covering a row it declares and the pass that witnessed each. Only a record
 * whose every row is covered is set aside; one with an uncovered row refuses instead ({@link coverageRefusalLines}).
 * The landing verbs print these and write them into the door ledger, so an override is never silent. Pure.
 *
 * @param judged every applicable record, resolved
 * @returns the lines, in record order; empty when nothing was set aside
 */
export function setAsideLines({ judged }: { judged: readonly JudgedRecord[] }): readonly string[] {
  const covering = coveringRecords({ judged });
  const coveredKeys = new Set(covering.flatMap((cover) => keysOf({ one: cover.one })));
  return judged.flatMap((one) => {
    if (one.witness?.kind !== "unwitnessed" || !isContradicted({ one })) {
      return [];
    }
    const keys = keysOf({ one });
    if (keys.some((key) => !coveredKeys.has(key))) {
      return [];
    }
    const by = covering
      .filter((cover) => keysOf({ one: cover.one }).some((key) => keys.includes(key)))
      .map((cover) => `${cover.one.record.path} (CLEAN ${cover.by})`);
    return [
      `${one.record.path} (CURRENT BROKEN ${one.witness.contradictedBy.join(", ")}) set aside: every row it ` +
        `declares is covered by ${by.join(", ")}`,
    ];
  });
}
