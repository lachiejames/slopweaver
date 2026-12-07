/**
 * The private-terms file's grammar as the console reads it: the two headers, the closed class set, and a row drawn
 * without its `source` cell. The CLI owns the file (`src/hygiene/privateTerms.ts`); the site cannot import `src/`, so
 * what the console needs of that grammar is restated here and bound to the canonical parser by
 * `__tests__/unit/privateTermFileMirror.test.ts`.
 *
 * Two readers use it. The proposal read (`./privateTermProposalRead.ts`) compares a proposal's new file with the
 * current one row by row, so it takes {@link privateTermRowsOf}'s rows with their comparison keys, which hold the
 * source and never leave the server. The whole-list read (`./privateTermsListRead.ts`) takes
 * {@link privateTermsListOf}, which checks every row the way the canonical parser does and returns only each row's
 * {@link PrivateTermRowView}: there is no source in that type to spread into an answer.
 *
 * Pure: text in, rows or `undefined` out. A failure never carries the text that failed.
 */
import printedWordings from "./privateTermPrintedWordings.json";

/** The seven-cell header every edit writes. */
const HEADER_V2 = "id\tclass\tflags\tpattern\tmeaning\tallowed-where\tsource";
/** The four-cell header, which carries no ids. */
const HEADER_V1 = "class\tflags\tpattern\tsource";

/** The closed class set, as `src/hygiene/privateTerms.ts` declares it. */
const CLASSES: ReadonlySet<string> = new Set([
  "owner-name",
  "owner-handle",
  "owner-address",
  "person",
  "organisation",
  "place",
  "health",
  "money",
  "topic",
]);
const TERM_ID = /^pt-[0-9a-f]{12}$/u;

/** One row as the console draws it: never its source. */
export interface PrivateTermRowView {
  /** Its `pt-` id, or `line-<n>` (its physical line) for a four-cell row, which carries none. */
  readonly termId: string;
  readonly className: string;
  readonly caseInsensitive: boolean;
  readonly pattern: string;
  /** What the owner said it is; `null` when the cell is blank or the row has four cells. */
  readonly meaning: string | null;
  /** Where the owner said it is fine; `null` when nowhere was named. */
  readonly allowedWhere: string | null;
}

/** One data row in seven-cell form, with the key the proposal proof compares it by. Server-only: it holds the source. */
export interface PrivateTermRow {
  readonly cells: readonly string[];
  readonly key: string;
}

/** A non-blank, non-comment line with the one-based physical line it sits on. */
interface NumberedLine {
  readonly line: number;
  readonly raw: string;
}

/** The non-blank, non-comment lines of a terms file, header first, each with its physical line. */
function linesOf({ text }: { text: string }): readonly NumberedLine[] {
  return text
    .split(/\r?\n/u)
    .map((raw, index) => ({ line: index + 1, raw }))
    .filter(({ raw }) => raw.trim().length > 0 && !raw.startsWith("#"));
}

/**
 * A terms file's data rows in seven-cell form, or `undefined` for any other shape. A seven-cell row is keyed by its
 * whole line, ids included; a four-cell row, which has no id, by the six cells the migration would give it.
 *
 * @param text the whole file
 * @returns its format and rows, or `undefined` when the header or a row's cell count is wrong
 */
export function privateTermRowsOf({
  text,
}: {
  text: string;
}): { readonly format: 1 | 2; readonly rows: readonly PrivateTermRow[] } | undefined {
  const [header, ...lines] = linesOf({ text }).map(({ raw }) => raw);
  if (header === HEADER_V2) {
    const rows = lines.map((line) => ({ cells: line.split("\t"), key: line }));
    return rows.every((row) => row.cells.length === 7) ? { format: 2, rows } : undefined;
  }
  if (header === HEADER_V1) {
    const split = lines.map((line) => line.split("\t"));
    if (!split.every((cells) => cells.length === 4)) {
      return undefined;
    }
    const rows = split.map(([className, flags, pattern, source]) => {
      const cells = ["", className, flags, pattern, "", "", source];
      return { cells, key: cells.slice(1).join("\t") };
    });
    return { format: 1, rows };
  }
  return undefined;
}

/** A cell read as absent when blank, as the store's own parser reads it. */
function optional({ cell }: { cell: string }): string | null {
  if (cell.trim() === "") {
    return null;
  }
  return cell;
}

/**
 * One seven-cell row drawn without its source, or `malformed` when its class, flags or pattern are not a row the store
 * writes.
 *
 * @param cells the row's seven cells
 * @param termId the name it is drawn under
 * @returns the view, or `malformed`
 */
export function privateTermRowView({
  cells,
  termId,
}: {
  cells: readonly string[];
  termId: string;
}): PrivateTermRowView | "malformed" {
  const [, className, flags, pattern, meaning, allowedWhere] = cells;
  if (!CLASSES.has(className) || (flags !== "i" && flags !== "-") || pattern.length === 0) {
    return "malformed";
  }
  return {
    allowedWhere: optional({ cell: allowedWhere }),
    caseInsensitive: flags === "i",
    className,
    meaning: optional({ cell: meaning }),
    pattern,
    termId,
  };
}

/**
 * Every fixed wording a private-term finding prints, as `src/hygiene/privateTerms.ts` words it: one sentence per class
 * and the withheld-line stand-in. The CLI refuses a pattern matching any of them, so the console does too. The text is
 * the CLI's, carried here as data (`./privateTermPrintedWordings.json`) because it is detector input never shown in the
 * app; the mirror test holds it equal to the canonical list.
 */
export const PRIVATE_TERM_PRINTED_WORDINGS: readonly string[] = printedWordings;

/**
 * Whether a pattern compiles under its flags, cannot match the empty string (which would match everywhere), and
 * matches none of the wording every finding prints.
 */
function patternStands({ pattern, caseInsensitive }: { pattern: string; caseInsensitive: boolean }): boolean {
  let re: RegExp;
  try {
    re = new RegExp(pattern, caseInsensitive ? "i" : "");
  } catch {
    return false;
  }
  return !re.test("") && !PRIVATE_TERM_PRINTED_WORDINGS.some((wording) => re.test(wording));
}

/** One row of a file of known format as a view, checked whole, or `undefined`. */
function listRowOf({ format, numbered }: { format: 1 | 2; numbered: NumberedLine }): PrivateTermRowView | undefined {
  const cells = numbered.raw.split("\t");
  let seven: readonly string[];
  let termId: string;
  if (format === 2) {
    if (cells.length !== 7 || !TERM_ID.test(cells[0])) {
      return undefined;
    }
    seven = cells;
    termId = cells[0];
  } else {
    if (cells.length !== 4) {
      return undefined;
    }
    const [className, flags, pattern, source] = cells;
    seven = ["", className, flags, pattern, "", "", source];
    termId = `line-${String(numbered.line)}`;
  }
  const view = privateTermRowView({ cells: seven, termId });
  if (view === "malformed" || !patternStands(view)) {
    return undefined;
  }
  return view;
}

/**
 * Every row of the current file as the owner sees it, in file order, or `undefined` when any part of it would not
 * load in the CLI. The whole list fails closed: a list missing a row it could not read would read as complete.
 *
 * @param text the whole file
 * @returns every row's view, an empty list for a header alone, or `undefined`
 */
export function privateTermsListOf({ text }: { text: string }): readonly PrivateTermRowView[] | undefined {
  const lines = linesOf({ text });
  if (lines.length === 0) {
    return undefined;
  }
  const [header, ...body] = lines;
  let format: 1 | 2;
  if (header.raw === HEADER_V2) {
    format = 2;
  } else if (header.raw === HEADER_V1) {
    format = 1;
  } else {
    return undefined;
  }
  const views: PrivateTermRowView[] = [];
  for (const numbered of body) {
    const view = listRowOf({ format, numbered });
    if (view === undefined || views.some((earlier) => earlier.termId === view.termId)) {
      return undefined;
    }
    views.push(view);
  }
  return views;
}
