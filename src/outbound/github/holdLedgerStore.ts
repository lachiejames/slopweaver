/**
 * The merge hold's journal over the store — the `github-hold-ledger` ledger (`ledger_line`, one row per journalled
 * transition, in `seq` order), appended to and read back by its newest rows.
 *
 * Every decision about a row is a pure function in `./holdLedger.ts`; this module appends lines and reads them back.
 * It is an APPEND rather than a replace — the opposite of `./mergeHoldStore.ts`, deliberately: the hold document says
 * what is held now, this says what has ever been held.
 *
 * ## Imported once, then the store is the journal
 *
 * The retired `$SLOPWEAVER_HOME/live/github/hold-ledger.jsonl` is copied line for line by the ledger's first
 * operation (`./mergeHoldHomeImport.ts`), and read by nothing after that. A line that will not decode imports as the
 * line it was and is skipped by the reader exactly as it always was.
 *
 * ## The newest rows, never the whole journal
 *
 * `recent` reads the ledger's newest `limit` lines (`readTail`), so `--history` costs the window it prints and never
 * the size of an append-only journal that only grows. A line in that window that will not decode is skipped, so a
 * window holding one may print fewer rows than asked for.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every failure is a {@link MergeHoldStoreError}. A failed append is narrated and swallowed by its callers
 * (`journal` in `src/cli/commands/github/holdDeps.ts`) — write tolerance, not a read fallback.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  type LedgerErrorFactories,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import { type HoldLedgerRow, holdLedgerLine, parseHoldLedgerRow } from "./holdLedger.js";
import { type MergeHoldStoreError, MergeHoldStoreErrors } from "./mergeHoldErrors.js";
import { holdLedgerImportFiles } from "./mergeHoldHomeImport.js";

/** The journal is one ledger stream. */
const STREAM = "";

/** The one door every writer and reader of the hold journal goes through. */
export interface HoldLedgerPort {
  /** Append one journalled transition. */
  readonly append: (request: {
    readonly home: string;
    readonly row: HoldLedgerRow;
  }) => Promise<Result<void, MergeHoldStoreError>>;
  /** The newest `limit` decodable rows among the newest `limit` lines, oldest first. */
  readonly recent: (request: {
    readonly home: string;
    readonly limit: number;
  }) => Promise<Result<readonly HoldLedgerRow[], MergeHoldStoreError>>;
}

/** The ledger's failure factories, in this domain's union. */
export const HOLD_LEDGER_ERRORS: LedgerErrorFactories<MergeHoldStoreError> = {
  alreadyAppended: ({ uniqueKey }) =>
    MergeHoldStoreErrors.holdLedgerLineRefused({ detail: `key ${uniqueKey} is taken` }),
  importUnreadable: MergeHoldStoreErrors.holdLedgerImportUnreadable,
  lineInvalid: MergeHoldStoreErrors.holdLedgerLineRefused,
  storeUnavailable: MergeHoldStoreErrors.holdLedgerStoreUnavailable,
};

/**
 * The port over whichever ledger it is handed — production's or a unit test's in-memory one.
 *
 * @param ledger the `github-hold-ledger` ledger
 * @returns the port
 */
export function holdLedgerPortOver({ ledger }: { ledger: LedgerOperations<MergeHoldStoreError> }): HoldLedgerPort {
  return {
    append: async ({ home, row }) => {
      const appended = await ledger.append({
        home,
        line: holdLedgerLine({ row }),
        stream: STREAM,
        uniqueKey: undefined,
      });
      return appended.isErr() ? err(appended.error) : ok(undefined);
    },
    recent: async ({ home, limit }) => {
      if (limit <= 0) {
        return ok([]);
      }
      const lines = await ledger.readTail({ home, limit, stream: STREAM });
      if (lines.isErr()) {
        return err(lines.error);
      }
      const rows: HoldLedgerRow[] = [];
      for (const stored of lines.value) {
        const text = ledgerLineText({ line: stored.line });
        const row = text === undefined ? undefined : parseHoldLedgerRow({ line: text });
        if (row !== undefined) {
          rows.push(row);
        }
      }
      return ok(rows);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `github hold`, `github release` and every stale observation journal through
 */
export function holdLedgerPort(): HoldLedgerPort {
  return holdLedgerPortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        errors: HOLD_LEDGER_ERRORS,
        importFiles: holdLedgerImportFiles,
        ledger: "github-hold-ledger",
      }),
    }),
  });
}
