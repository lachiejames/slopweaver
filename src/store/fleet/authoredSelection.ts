/**
 * Which part of the authored class one walk covers — the line `store import-fleet` draws between its `authored` leg
 * and its `memory` leg, so a run of every leg reads each authored file exactly once and the memory leg alone
 * enters no directory but the memory ones.
 *
 * Memory is the top-level directories named in {@link MEMORY_DIRECTORY_NAMES}: `claude-memory`, the mirror of
 * Claude Code's auto-memory (`./claudeMemoryMirror.ts`), and every `memory-deindexed-*` directory, the memory
 * files pruned from an index and kept nowhere else. Both rows are in `./authoredDirectoryRows.ts`.
 *
 * A selection is judged by a path's FIRST segment only, so a walk can refuse a top-level directory before it reads
 * a single entry of it: the memory selection never lists `talk/` or anything else outside the memory directories.
 */

/**
 * The selections a walk can be asked for: every authored file (`store authored-restore`, the repoint reader), the
 * memory directories alone (the `memory` leg), or everything else (the `authored` leg).
 */
export type AuthoredSelection = "every" | "memory" | "not-memory";

/** The top-level memory directories: an exact name, or a prefix a sibling's name must carry and run past. */
const MEMORY_DIRECTORY_NAMES: readonly { readonly name: string; readonly prefix: boolean }[] = [
  { name: "claude-memory", prefix: false },
  { name: "memory-deindexed-", prefix: true },
];

/**
 * Whether a top-level entry of the home is one of the memory directories.
 *
 * @param name the entry's own name, with no `/`
 * @returns true for `claude-memory` and for a name that runs past `memory-deindexed-`
 */
export function isMemoryDirectoryName({ name }: { name: string }): boolean {
  return MEMORY_DIRECTORY_NAMES.some((row) =>
    row.prefix ? name.startsWith(row.name) && name.length > row.name.length : name === row.name,
  );
}

/**
 * Whether a home-relative path falls inside one selection.
 *
 * A top-level FILE (a boot file, `plans.json`) is never memory, so it falls in `not-memory` and `every`.
 *
 * @param selection which part of the authored class the walk covers
 * @param relativePath the path under the home, `/`-separated
 * @returns true when a walk with that selection may list the path
 */
export function inAuthoredSelection({
  selection,
  relativePath,
}: {
  selection: AuthoredSelection;
  relativePath: string;
}): boolean {
  if (selection === "every") {
    return true;
  }
  const slash = relativePath.indexOf("/");
  const memory = slash > 0 && isMemoryDirectoryName({ name: relativePath.slice(0, slash) });
  return selection === "memory" ? memory : !memory;
}

/** What one selection's absence rewrite changes: the held rows to clear, and the paths to insert. */
export interface AbsentReplacement {
  /** Held absent paths inside the selection that this walk found present again. */
  readonly clear: readonly string[];
  /** Absent paths no row holds yet. */
  readonly insert: readonly string[];
}

/**
 * Rewrite one selection's share of `authored_absent` and leave every other row alone.
 *
 * A leg walks only its own selection, so a path outside it is one this walk never looked for: clearing its row
 * would bring back a file deleted since, and the leg that does walk it owns that row.
 *
 * @param held every path `authored_absent` holds now, any selection
 * @param absent the stored paths inside the selection this walk did not find
 * @param selection the part of the authored class the walk covered
 * @returns the held rows inside the selection to clear, and the new paths to insert
 */
export function planAbsentReplacement({
  held,
  absent,
  selection,
}: {
  held: readonly string[];
  absent: readonly string[];
  selection: AuthoredSelection;
}): AbsentReplacement {
  const wanted = new Set(absent);
  const holding = new Set(held);
  return {
    clear: held.filter((path) => !wanted.has(path) && inAuthoredSelection({ relativePath: path, selection })),
    insert: absent.filter((path) => !holding.has(path)),
  };
}
