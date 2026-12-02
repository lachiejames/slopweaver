/**
 * The line alignment a moved-unchanged claim is judged by: which lines of an added block pair with which lines of a
 * removed run, in order. Pure: two lists of comparison keys in, index pairs out.
 *
 * Among the alignments pairing the most lines it keeps the one leaving the fewest lines unpaired between its first and
 * last pair, so a wrapper line repeating a moved line's text never splits the move. Each call holds two score tables
 * of (added + 1) × (removed + 1) entries; the residue that follows is stated in `descriptionReviewMovedUnchanged.ts`.
 */

/**
 * The best alignment's score for every pair of suffixes, in two tables. A score is `matches × weight − gaps`, with
 * `weight` above any possible gap count, so the most matches wins and, among those, the fewest lines left unaligned
 * between the first and last match. `before` scores a suffix where no match has been made yet, so a skipped line
 * is free (wrapper ahead of the move); `inside` scores one after a match, where a skipped line costs one and
 * stopping is free (wrapper after it). Charging a skip eagerly is sound: skipping and then stopping is never better
 * than stopping at once.
 */
interface AlignmentTables {
  readonly before: Float64Array;
  readonly inside: Float64Array;
  readonly columns: number;
  readonly weight: number;
}

/** Fill the two alignment tables from the last lines back. */
function alignmentTables({
  added,
  removed,
}: {
  added: readonly string[];
  removed: readonly string[];
}): AlignmentTables {
  const columns = removed.length + 1;
  const weight = added.length + removed.length + 1;
  // A suffix with either side empty scores 0 in both tables, which a fresh array already holds.
  const before = new Float64Array((added.length + 1) * columns);
  const inside = new Float64Array((added.length + 1) * columns);
  for (let a = added.length - 1; a >= 0; a -= 1) {
    for (let r = removed.length - 1; r >= 0; r -= 1) {
      const at = a * columns + r;
      const skipAdded = at + columns;
      const match = added[a] === removed[r] ? inside[skipAdded + 1]! + weight : 0;
      inside[at] = Math.max(match, inside[skipAdded]! - 1, inside[at + 1]! - 1);
      before[at] = Math.max(match, before[skipAdded]!, before[at + 1]!);
    }
  }
  return { before, columns, inside, weight };
}

/** The move a traceback makes at one cell. */
type TracebackStep = "match" | "skip-added" | "skip-removed" | "stop";

/** The traceback's move at `(a, r)`: the one whose score the cell holds, `before` until the first pair is made. */
function tracebackStep({
  tables,
  added,
  removed,
  a,
  r,
  paired,
}: {
  tables: AlignmentTables;
  added: readonly string[];
  removed: readonly string[];
  a: number;
  r: number;
  paired: boolean;
}): TracebackStep {
  const { before, columns, inside, weight } = tables;
  const at = a * columns + r;
  const table = paired ? inside : before;
  if (table[at] === 0) {
    return "stop";
  }
  if (added[a] === removed[r] && table[at] === inside[at + columns + 1]! + weight) {
    return "match";
  }
  const skipCost = paired ? 1 : 0;
  return table[at] === table[at + columns]! - skipCost ? "skip-added" : "skip-removed";
}

/**
 * The index pairs of the best alignment of two key lists, in order: the most pairs, and among those the fewest keys
 * left unpaired between the first pair and the last.
 *
 * @param added the added block's keys, in patch order
 * @param removed the removed run's keys, in patch order
 * @returns each pair as `[added index, removed index]`, empty when the lists share no key
 */
export function alignedPairs({
  added,
  removed,
}: {
  added: readonly string[];
  removed: readonly string[];
}): readonly (readonly [number, number])[] {
  const tables = alignmentTables({ added, removed });
  const pairs: (readonly [number, number])[] = [];
  let a = 0;
  let r = 0;
  while (a < added.length && r < removed.length) {
    const step = tracebackStep({ a, added, paired: pairs.length > 0, r, removed, tables });
    if (step === "stop") {
      return pairs;
    }
    if (step === "match") {
      pairs.push([a, r]);
    }
    a += step === "skip-removed" ? 0 : 1;
    r += step === "skip-added" ? 0 : 1;
  }
  return pairs;
}
