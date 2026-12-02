/**
 * Whether a `moved-unchanged` self-review comment is true of the change set — decided from the patch before any
 * reviewer runs, and pure.
 *
 * Why it exists: a ♻️ comment says a block moved without a change, and that is a fact the diff settles, yet it was
 * left to the reviewer. Measured on one description across five review passes (row
 * `one-description-review-pass-does-not-report-every`): a ♻️ comment over an extracted function whose one output
 * expression had changed (`session.handle` removed, `target.session.handle` added) was byte-identical in every packet,
 * passed four reviews and failed the fifth. A reviewer's recall is below 1; an alignment of lines is not.
 *
 * The criterion, exactly:
 *
 * - The anchor must be an ADDED line. Inside a file git reports as renamed, a line outside any added block is carried
 *   by the rename and the comment holds: git found the old file in the new one.
 * - The claimed block is the maximal run of added lines around the anchor in one hunk — never the whole hunk, which
 *   may hold an unrelated edit past a context line.
 * - The block is aligned with each run of removed lines, anywhere in the patch because a genuine move crosses files,
 *   by a longest common subsequence — among those, the one leaving the fewest lines unaligned inside its span, so a
 *   wrapper line repeating a moved line's text never splits the move — every line trimmed at its edges and blank
 *   lines left out. Its SOURCE is the
 *   run aligning the most lines; on a tie the one with the fewest changes, then the first in patch order, so an
 *   earlier run that happens to share as many lines never hides an exact source. Between the first and last aligned pair, every line on either side that did not align is a change: an added
 *   one was inserted or rewritten, a removed one dropped or rewritten. Outside that span an added line is new
 *   wrapper (an extracted function's signature, its closing brace) and a removed line is code that went elsewhere.
 *
 * Why an alignment, not "every added line was removed somewhere": an extraction always adds a signature nobody
 * removed, so that rule refuses every honest "extracted unchanged" comment; and it passes an edited line whenever an
 * unrelated removed line elsewhere happens to carry the same text.
 *
 * The residue, stated:
 *
 * - A line inserted at either edge of the moved span reads as wrapper.
 * - A block moved from two removed runs is aligned against the source alone, so its other half is read as wrapper.
 * - A removed run aligning MORE lines than a verbatim source (it carried the wrapper's own lines too) is taken as the
 *   source and its changes reported, because preferring any change-free run instead would let a one-line run such
 *   as `}` vouch for every block.
 * - Each alignment holds two score tables of (added lines + 1) × (removed lines + 1) entries, so a ♻️ claim on a very
 *   large block against a very large removed run costs memory and time in proportion to that product. Unmeasured:
 *   no packet measured so far has carried a block of that size.
 * - "Unchanged" written as prose inside another kind of comment stays the reviewer's to catch.
 */
import { type PatchFile, patchFiles } from "./descriptionReviewPatchFiles.js";
import type { DescriptionReviewComment } from "./descriptionReviewTypes.js";
import { claimsMovedUnchanged } from "./selfReview.js";

/**
 * One patch line a finding names: its side's path and line number, and its exact text.
 *
 * @internal — read through {@link MovedUnchangedClaimFinding}; nothing outside this module names it.
 */
export interface MovedUnchangedLine {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

/** Why one ♻️ comment is false of the change set. */
export type MovedUnchangedClaimFinding =
  | { readonly kind: "anchor-not-added"; readonly comment: DescriptionReviewComment }
  | { readonly kind: "empty-added-block"; readonly comment: DescriptionReviewComment }
  | { readonly kind: "no-removed-source"; readonly comment: DescriptionReviewComment }
  | {
      readonly kind: "changed-in-move";
      readonly comment: DescriptionReviewComment;
      /** Added lines inside the moved span that align with no removed line, by their new-side place. */
      readonly inserted: readonly MovedUnchangedLine[];
      /** Removed lines inside the moved span that align with no added line, by their old-side place. */
      readonly dropped: readonly MovedUnchangedLine[];
    };

/** One non-blank line of a block, trimmed for comparison and placed for a finding. */
interface BlockLine {
  readonly key: string;
  readonly at: MovedUnchangedLine;
}

/** Every maximal run of removed lines in one hunk, non-blank lines only, each placed on the old side. */
function removedRuns({ files }: { files: readonly PatchFile[] }): readonly (readonly BlockLine[])[] {
  const runs: BlockLine[][] = [];
  for (const file of files) {
    let current: BlockLine[] | undefined;
    let currentHunk = -1;
    for (const line of file.lines) {
      if (line.kind !== "del") {
        current = undefined;
        continue;
      }
      if (current === undefined || currentHunk !== line.hunk) {
        current = [];
        currentHunk = line.hunk;
        runs.push(current);
      }
      if (line.text.trim() !== "") {
        current.push({ at: { line: line.oldLine, path: file.oldPath!, text: line.text }, key: line.text.trim() });
      }
    }
  }
  return runs.filter((run) => run.length > 0);
}

/** The maximal run of added lines in one hunk around the line at `index`, non-blank lines only. */
function addedBlockAround({
  file,
  index,
}: {
  file: PatchFile & { newPath: string };
  index: number;
}): readonly BlockLine[] {
  const { lines } = file;
  const anchor = lines[index]!;
  const inBlock = (at: number): boolean => {
    const line = lines[at];
    return line?.kind === "add" && line.hunk === anchor.hunk;
  };
  let first = index;
  while (inBlock(first - 1)) {
    first -= 1;
  }
  let last = index;
  while (inBlock(last + 1)) {
    last += 1;
  }
  return lines
    .slice(first, last + 1)
    .flatMap((line) =>
      line.kind === "add" && line.text.trim() !== ""
        ? [{ at: { line: line.newLine, path: file.newPath, text: line.text }, key: line.text.trim() }]
        : [],
    );
}

/** How many lines two blocks share, counted as multisets. */
function sharedCount({ left, right }: { left: readonly BlockLine[]; right: readonly BlockLine[] }): number {
  const pool = new Map<string, number>();
  for (const line of right) {
    const counted = pool.get(line.key);
    pool.set(line.key, counted === undefined ? 1 : counted + 1);
  }
  let shared = 0;
  for (const line of left) {
    const remaining = pool.get(line.key);
    if (remaining !== undefined && remaining > 0) {
      pool.set(line.key, remaining - 1);
      shared += 1;
    }
  }
  return shared;
}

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
  added: readonly BlockLine[];
  removed: readonly BlockLine[];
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
      const match = added[a]!.key === removed[r]!.key ? inside[skipAdded + 1]! + weight : 0;
      inside[at] = Math.max(match, inside[skipAdded]! - 1, inside[at + 1]! - 1);
      before[at] = Math.max(match, before[skipAdded]!, before[at + 1]!);
    }
  }
  return { before, columns, inside, weight };
}

/** The index pairs of the alignment the tables score best, in order. */
function alignedPairs({
  added,
  removed,
}: {
  added: readonly BlockLine[];
  removed: readonly BlockLine[];
}): readonly (readonly [number, number])[] {
  const { before, columns, inside, weight } = alignmentTables({ added, removed });
  const pairs: (readonly [number, number])[] = [];
  let a = 0;
  let r = 0;
  while (a < added.length && r < removed.length) {
    const at = a * columns + r;
    const table = pairs.length === 0 ? before : inside;
    if (table[at] === 0) {
      return pairs;
    }
    const matches = added[a]!.key === removed[r]!.key && table[at] === inside[at + columns + 1]! + weight;
    const skipCost = pairs.length === 0 ? 0 : 1;
    if (matches) {
      pairs.push([a, r]);
      a += 1;
      r += 1;
    } else if (table[at] === table[at + columns]! - skipCost) {
      a += 1;
    } else {
      r += 1;
    }
  }
  return pairs;
}

/** The lines of a block strictly between two indexes that no aligned pair names. */
function unalignedBetween({
  lines,
  aligned,
  first,
  last,
}: {
  lines: readonly BlockLine[];
  aligned: ReadonlySet<number>;
  first: number;
  last: number;
}): readonly MovedUnchangedLine[] {
  return lines.slice(first + 1, last).flatMap((line, offset) => (aligned.has(first + 1 + offset) ? [] : [line.at]));
}

/** A block aligned with one removed run: how many lines aligned, and what changed inside the moved span. */
interface Alignment {
  readonly aligned: number;
  readonly inserted: readonly MovedUnchangedLine[];
  readonly dropped: readonly MovedUnchangedLine[];
}

/** Align a claimed block with one removed run sharing at least one line with it. */
function alignWith({ block, source }: { block: readonly BlockLine[]; source: readonly BlockLine[] }): Alignment {
  const pairs = alignedPairs({ added: block, removed: source });
  const [firstAdded, firstRemoved] = pairs[0]!;
  const [lastAdded, lastRemoved] = pairs.at(-1)!;
  return {
    aligned: pairs.length,
    dropped: unalignedBetween({
      aligned: new Set(pairs.map(([, removed]) => removed)),
      first: firstRemoved,
      last: lastRemoved,
      lines: source,
    }),
    inserted: unalignedBetween({
      aligned: new Set(pairs.map(([added]) => added)),
      first: firstAdded,
      last: lastAdded,
      lines: block,
    }),
  };
}

/** True when `candidate` is the better source: more lines aligned, or as many and fewer changes inside the span. */
function betterSource({ candidate, best }: { candidate: Alignment; best: Alignment | undefined }): boolean {
  if (best === undefined || candidate.aligned > best.aligned) {
    return true;
  }
  const changes = ({ alignment }: { alignment: Alignment }): number =>
    alignment.inserted.length + alignment.dropped.length;
  return candidate.aligned === best.aligned && changes({ alignment: candidate }) < changes({ alignment: best });
}

/** Align a claimed block with its source and name every change inside the moved span; undefined when there is none. */
function changesInMove({
  comment,
  block,
  runs,
}: {
  comment: DescriptionReviewComment;
  block: readonly BlockLine[];
  runs: readonly (readonly BlockLine[])[];
}): MovedUnchangedClaimFinding | undefined {
  let best: Alignment | undefined;
  for (const run of runs) {
    // An alignment never pairs more lines than the two blocks share, so a run sharing fewer cannot win.
    const shared = sharedCount({ left: block, right: run });
    if (shared > 0 && (best === undefined || shared >= best.aligned)) {
      const candidate = alignWith({ block, source: run });
      if (betterSource({ best, candidate })) {
        best = candidate;
      }
    }
  }
  if (best === undefined) {
    return { comment, kind: "no-removed-source" };
  }
  if (best.inserted.length === 0 && best.dropped.length === 0) {
    return undefined;
  }
  return { comment, dropped: best.dropped, inserted: best.inserted, kind: "changed-in-move" };
}

/** Judge one ♻️ comment against the patch; undefined when it holds. */
function findingFor({
  comment,
  files,
  runs,
}: {
  comment: DescriptionReviewComment;
  files: readonly PatchFile[];
  runs: readonly (readonly BlockLine[])[];
}): MovedUnchangedClaimFinding | undefined {
  const file = files.find((one): one is PatchFile & { newPath: string } => one.newPath === comment.path);
  if (file === undefined) {
    return { comment, kind: "anchor-not-added" };
  }
  const index = file.lines.findIndex((line) => line.kind !== "del" && line.newLine === comment.line);
  if (file.lines[index]?.kind !== "add") {
    return file.renamed ? undefined : { comment, kind: "anchor-not-added" };
  }
  const block = addedBlockAround({ file, index });
  if (block.length === 0) {
    return { comment, kind: "empty-added-block" };
  }
  return changesInMove({ block, comment, runs });
}

/**
 * Every `moved-unchanged` comment the change set contradicts, in the order the comments are given. A comment of any
 * other kind is not read.
 *
 * @param comments every outgoing comment, rendered as GitHub receives it
 * @param patch the change set's unified patch, exactly as the packet stores it
 * @returns one finding per false ♻️ comment, empty when every one holds
 */
export function movedUnchangedClaimFindings({
  comments,
  patch,
}: {
  comments: readonly DescriptionReviewComment[];
  patch: string;
}): readonly MovedUnchangedClaimFinding[] {
  const claims = comments.filter((comment) => claimsMovedUnchanged({ body: comment.body }));
  if (claims.length === 0) {
    return [];
  }
  const files = patchFiles({ patch });
  const runs = removedRuns({ files });
  return claims.flatMap((comment) => {
    const finding = findingFor({ comment, files, runs });
    return finding === undefined ? [] : [finding];
  });
}

/** Placed lines as a refusal names them, each `<path>:<line> "<text>"`. */
function placedLines({ lines }: { lines: readonly MovedUnchangedLine[] }): string {
  return lines.map((one) => `${one.path}:${String(one.line)} ${JSON.stringify(one.text)}`).join(", ");
}

/** How one finding reads in a refusal. */
function findingSentence({ finding }: { finding: MovedUnchangedClaimFinding }): string {
  const at = `${finding.comment.path}:${String(finding.comment.line)}`;
  switch (finding.kind) {
    case "anchor-not-added":
      return `${at} is not an added line of the change set, so the comment there claims the move of nothing; anchor it on a moved line`;
    case "empty-added-block":
      return `${at} sits in an added block of blank lines only, so there is nothing to compare`;
    case "no-removed-source":
      return `${at}: no line of its added block was removed anywhere in the change set, so nothing moved into it`;
    case "changed-in-move": {
      const parts = [
        ...(finding.inserted.length === 0 ? [] : [`added ${placedLines({ lines: finding.inserted })}`]),
        ...(finding.dropped.length === 0 ? [] : [`removed ${placedLines({ lines: finding.dropped })}`]),
      ];
      return `${at}: the moved code changed on the way, ${parts.join("; ")}`;
    }
    default: {
      const unreachable: never = finding;
      return unreachable;
    }
  }
}

/** A ♻️ comment the change set contradicts: the packet would ask a reviewer to judge a claim the diff already settles. */
export interface DescriptionReviewMovedUnchangedError {
  readonly code: "MOVED_UNCHANGED_FALSE";
  readonly message: string;
  readonly findings: readonly MovedUnchangedClaimFinding[];
}

/** The builder for the moved-unchanged failure, spread into `DescriptionReviewErrors`. */
export const DescriptionReviewMovedUnchangedErrors = {
  movedUnchangedFalse: ({
    findings,
  }: {
    findings: readonly MovedUnchangedClaimFinding[];
  }): DescriptionReviewMovedUnchangedError => ({
    code: "MOVED_UNCHANGED_FALSE",
    findings,
    message:
      `${String(findings.length)} ♻️ moved-unchanged comment(s) are false of the change set: ` +
      `${findings.map((finding) => findingSentence({ finding })).join("; ")}. ` +
      "A ♻️ comment says the block moved without a change; make the move exact, or say what changed in a " +
      "behaviour-change comment instead. Nothing was prepared and no review was spent.",
  }),
} as const;
