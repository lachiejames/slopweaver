/**
 * The hand-step register as the store holds it — its lines and its retirements — and the pure reads over it.
 *
 * The store keeps one row per physical line, as bytes (`../store/schema/handSteps.ts`), so this module is where a
 * line becomes rows again, through the register's one reader (`./row.ts`). Every rule the file reader applied holds
 * here unchanged: a blank line is nothing, a line that is not UTF-8 is unreadable rather than repaired, an unreadable
 * line is carried out in `unparsed` for every caller to print, and a retirement takes a line out of `unparsed` only
 * while it still matches both lines it names (`./lineRetirement.ts`).
 *
 * Pure: values in, values out.
 */
import { createHash } from "node:crypto";

import type { HandStepError } from "./errors.js";
import { lineSha256, parseLineRetirement, type ScannedLine } from "./lineRetirement.js";
import { splitRetiredLines } from "./lineRetirementSidecar.js";
import { type HandRow, rowsOfLine } from "./row.js";
import type { HandRowsRead } from "./store.js";

/** One line of the register as stored: the number it is reported under, and its exact bytes. */
export interface StoredHandLine {
  /** An imported line keeps its number in the old file; a later line numbers on from the last imported one. */
  readonly lineNumber: number;
  readonly line: Buffer;
}

/** The whole register as one read of the store found it. */
export interface StoredHandRegister {
  /** Every line, in register order. */
  readonly lines: readonly StoredHandLine[];
  /** Every retirement's JSON line, in the order recorded. */
  readonly retirements: readonly string[];
}

/** An empty register, as a home that never held one reads. */
export const EMPTY_STORED_HAND_REGISTER: StoredHandRegister = { lines: [], retirements: [] };

/** One stored line before it is numbered: its bytes, and its number in the old file when it was imported. */
export interface UnnumberedHandLine {
  readonly line: Buffer;
  readonly legacyLineNumber: number | null;
}

/**
 * Number the stored lines: an imported line keeps the number it had in the old file, and every line the store was
 * handed since numbers on from the highest of those — so a retirement written against an imported line's number still
 * names it, and the numbers of later lines never move, because nothing is ever deleted from the register.
 *
 * @param rows the lines in register order
 * @returns the numbered lines, in the same order
 */
export function numberedHandLines({ rows }: { rows: readonly UnnumberedHandLine[] }): readonly StoredHandLine[] {
  let last = 0;
  for (const row of rows) {
    if (row.legacyLineNumber !== null && row.legacyLineNumber > last) {
      last = row.legacyLineNumber;
    }
  }
  return rows.map((row) => {
    if (row.legacyLineNumber !== null) {
      return { line: row.line, lineNumber: row.legacyLineNumber };
    }
    last += 1;
    return { line: row.line, lineNumber: last };
  });
}

/** The strict decoder: a line holding a byte that is not UTF-8 throws rather than being repaired. */
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** What the file reader delivered for a line that was not UTF-8: one lone U+FFFD, which no row parses as. */
const UNDECODABLE_LINE = "�";

/** One stored line's text, or the placeholder for one that is not UTF-8. */
function lineTextOf({ line }: { line: Buffer }): { readonly text: string; readonly undecodable: boolean } {
  try {
    return { text: STRICT_UTF8.decode(line), undecodable: false };
  } catch {
    return { text: UNDECODABLE_LINE, undecodable: true };
  }
}

/**
 * Every row the stored register holds, in order, plus the lines that were not rows and those of them retired — the
 * same answer the file reader gave over the same lines.
 *
 * @param stored one read of the store
 * @returns the rows, the unparseable lines and the retired ones
 */
export function handRowsReadOf({ stored }: { stored: StoredHandRegister }): HandRowsRead {
  const retirements = stored.retirements.flatMap((text) => {
    const retirement = parseLineRetirement({ text });
    return retirement === undefined ? [] : [retirement];
  });
  const named = new Set(retirements.flatMap((retirement) => [retirement.lineNumber, retirement.settledByLine]));
  const shaOf = new Map<number, string>();
  const rows: HandRow[] = [];
  const skipped: HandStepError[] = [];
  for (const { line, lineNumber } of stored.lines) {
    const { text, undecodable } = lineTextOf({ line });
    if (text.trim().length === 0) {
      continue;
    }
    // Hashed only for a line a retirement names, and never for one that is not UTF-8: an undecodable line stays
    // unparsed whatever a retirement claims.
    if (named.has(lineNumber) && !undecodable) {
      shaOf.set(lineNumber, lineSha256({ text }));
    }
    const parsed = rowsOfLine({ line: text, lineNumber });
    if (parsed.isErr()) {
      skipped.push(parsed.error);
      continue;
    }
    rows.push(...parsed.value);
  }
  return { rows, ...splitRetiredLines({ retirements, shaOf, skipped }) };
}

/** What `hand line-retire` plans over: every nonblank line, read or not, and the digest it previews against. */
export interface StoredRegisterScan {
  readonly lines: readonly ScannedLine[];
  /**
   * The sha-256 of every line's bytes, each followed by a newline — over an imported register, the digest of the old
   * file itself when it held no blank line. A retirement is applied only against the digest it was previewed at.
   */
  readonly sourceSha256: string;
}

/**
 * Every nonblank line, read or not, with its hash — the scan `hand line-retire` plans its retirements over.
 *
 * @param stored one read of the store
 * @returns the scanned lines and the digest of the register they came from
 */
export function storedRegisterScan({ stored }: { stored: StoredHandRegister }): StoredRegisterScan {
  const digest = createHash("sha256");
  const lines: ScannedLine[] = [];
  for (const { line, lineNumber } of stored.lines) {
    digest.update(line);
    digest.update("\n");
    const { text } = lineTextOf({ line });
    if (text.trim().length === 0) {
      continue;
    }
    const sha256 = lineSha256({ text });
    const parsed = rowsOfLine({ line: text, lineNumber });
    lines.push(
      parsed.isOk()
        ? { lineNumber, readable: true, rows: parsed.value, sha256, text }
        : { lineNumber, readable: false, sha256, text },
    );
  }
  return { lines, sourceSha256: digest.digest("hex") };
}
