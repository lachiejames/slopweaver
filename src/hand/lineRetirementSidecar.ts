/**
 * How a register read applies its line retirements: which skipped lines a retirement still holds over.
 *
 * The retirements live in the store beside the register's lines (`../store/schema/handSteps.ts`); the old
 * `unreadable-retirements.jsonl` sidecar is imported once with the register (`./registerHomeFiles.ts`). Every retirement
 * that is not well formed is honoured as NO retirement: the gaps it would have closed stay reported, which is the safe
 * direction for a reader whose silence means nothing is waiting on the owner.
 */
import type { HandStepError } from "./errors.js";
import { holdingRetirements, type LineRetirement } from "./lineRetirement.js";
import { skippedLines } from "./postingChecks.js";

/**
 * The old sidecar's file name, in the register's own directory — read only by the one-time import.
 *
 * @internal
 */
export const RETIREMENT_SIDECAR_FILE = "unreadable-retirements.jsonl";

/** A skipped line a retirement still holds over (`./lineRetirement.ts`): its step is proven settled by a later line. */
export interface RetiredHandLine {
  readonly lineNumber: number;
  readonly stepId: string;
  readonly reason: string;
}

/**
 * Split the lines one read skipped into those a retirement still holds over and those it does not. A retirement holds
 * only while its line number and the sha256 of that line's text, and the same of the later line that settled its
 * step, still match what the read hashed; anything else leaves the line unparsed.
 *
 * @param retirements every retirement the sidecar holds
 * @param shaOf the sha256 the read took of each line a retirement names
 * @param skipped every line the read skipped, in line order
 * @returns the retired lines, and every skipped line no retirement holds over
 */
export function splitRetiredLines({
  retirements,
  shaOf,
  skipped,
}: {
  retirements: readonly LineRetirement[];
  shaOf: ReadonlyMap<number, string>;
  skipped: readonly HandStepError[];
}): { readonly retired: readonly RetiredHandLine[]; readonly unparsed: readonly HandStepError[] } {
  if (retirements.length === 0 || skipped.length === 0) {
    return { retired: [], unparsed: skipped };
  }
  const holding = holdingRetirements({ retirements, shaOf, unreadable: new Set(skippedLines({ unparsed: skipped })) });
  const retired: RetiredHandLine[] = [];
  const unparsed: HandStepError[] = [];
  for (const error of skipped) {
    const retirement = error.code === "CORRUPT_ROW" ? holding.get(error.lineNumber) : undefined;
    if (retirement === undefined) {
      unparsed.push(error);
    } else {
      retired.push({ lineNumber: retirement.lineNumber, reason: retirement.reason, stepId: retirement.stepId });
    }
  }
  return { retired, unparsed };
}
