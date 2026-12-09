/**
 * The port shape the recipe's append-only registers share — the repairs register and the failure explanations
 * register, each one ledger of `ledger_line` (`src/store/ledgerRegister.ts`), one row per line, read back in `seq`
 * order: append one row, and read every row with the positions of the lines that did not read as one.
 *
 * **Lines stay lines.** A line is stored as the exact text it was appended as, and the one-time import copies every
 * line of the retired JSONL file verbatim, never decoding it, so a torn or hand-edited line imports as the one
 * unreadable line it is and is counted `unparsed` here exactly as the file reader counted it. A line that is not UTF-8,
 * one that is not JSON and one the domain parser refuses are each counted and skipped, so one bad line never hides
 * every good one. `unparsed` holds 1-based positions in the ledger's own order, as line numbers did in the file.
 *
 * A store outage is the domain's own refusal: no port here reads the retired file once the ledger's import marker
 * exists, and none reads it at all on an outage.
 */
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse, safeJsonStringify } from "#lib/safeJson.js";

import {
  forEachLedgerPage,
  type LedgerErrorFactories,
  type LedgerOperations,
  ledgerLineText,
} from "../../store/ledgerRegister.js";
import type { RecipeError } from "./errors.js";
import { type RecipeStoreRegister, recipeStoreErrors } from "./storeErrors.js";

/**
 * The ledger adapter's failure factories for one recipe ledger, each building that register's own code
 * (`./storeErrors.ts`). A line no ledger can hold — empty, or carrying a newline — is the register's `invalid`.
 *
 * @param register which recipe register the refusal is about
 * @returns the factories `src/store/ledgerRegister.ts` takes
 */
export function recipeLedgerErrors({ register }: { register: RecipeStoreRegister }): LedgerErrorFactories<RecipeError> {
  const errors = recipeStoreErrors({ register });
  return {
    alreadyAppended: errors.alreadyAppended,
    importUnreadable: errors.importUnreadable,
    lineInvalid: ({ detail }) => errors.invalid({ detail, key: "line" }),
    storeUnavailable: errors.storeUnavailable,
  };
}

/** One append-only register: append a row, read every row with the lines that did not read as one. */
export interface RecipeLedger<Row, E> {
  readonly append: (request: { readonly home: string; readonly row: Row }) => Promise<Result<void, E>>;
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<{ readonly rows: readonly Row[]; readonly unparsed: readonly number[] }, E>>;
}

/** The two recipe ledgers that answer in this directory's `RecipeError`. */
export type RecipeLedgerPort<Row> = RecipeLedger<Row, RecipeError>;

/** Lines read per page: a fold over the whole register reads it this many at a time, never as one string. */
const PAGE_LINES = 500;

/** The one stream a single-stream ledger writes. */
const SINGLE_STREAM = "";

/**
 * The port over whichever ledger operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param ledger the ledger's append and reads
 * @param parse the domain's reading of one decoded line, `undefined` when it is not a row
 * @param label what one line is, for the JSON reader's size guard
 * @returns the port
 */
export function recipeLedgerOver<Row, E>({
  ledger,
  parse,
  label,
}: {
  ledger: LedgerOperations<E>;
  parse: (request: { readonly value: unknown }) => Row | undefined;
  label: string;
}): RecipeLedger<Row, E> {
  return {
    append: async ({ home, row }) => {
      const appended = await ledger.append({
        home,
        line: safeJsonStringify({ label, value: row }),
        stream: SINGLE_STREAM,
        uniqueKey: undefined,
      });
      if (appended.isErr()) {
        return err(appended.error);
      }
      return ok(undefined);
    },
    read: async ({ home }) => {
      const rows: Row[] = [];
      const unparsed: number[] = [];
      let position = 0;
      const visited = await forEachLedgerPage({
        home,
        ledger,
        pageSize: PAGE_LINES,
        stream: SINGLE_STREAM,
        visit: (page) => {
          for (const stored of page) {
            position += 1;
            const row = rowOf({ label, line: stored.line, parse });
            if (row === undefined) {
              unparsed.push(position);
            } else {
              rows.push(row);
            }
          }
        },
      });
      if (visited.isErr()) {
        return err(visited.error);
      }
      return ok({ rows, unparsed });
    },
  };
}

/**
 * One stored line as a row, or `undefined` when its bytes are not UTF-8, its text is not JSON, or the domain parser
 * refuses it — each of which a reader counts and skips.
 *
 * @param line the line's bytes
 * @param parse the domain's reading of one decoded value
 * @param label what one line is
 * @returns the row, or undefined
 */
function rowOf<Row>({
  line,
  parse,
  label,
}: {
  line: Buffer;
  parse: (request: { readonly value: unknown }) => Row | undefined;
  label: string;
}): Row | undefined {
  const text = ledgerLineText({ line });
  if (text === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label, text });
  } catch {
    return undefined;
  }
  return parse({ value });
}
