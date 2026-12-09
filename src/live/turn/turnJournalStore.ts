/**
 * Where one turn's own journal lives — the `slack-turn-journal` ledger, one stream per ask, keyed exactly like
 * `./dispatchStore.ts` keys a dispatch record, so an ask's worker, its dispatch, its review and its text history all
 * answer to one name.
 *
 * An append rather than a read-modify-write, for the same reason `./progressLog.ts` appends: more than one process may
 * write the journal — every `turn resume` the worker runs — and each append is one ledger line that cannot lose
 * another's. The retired `live/slack/turn-journal/<askKey>.jsonl` files are imported once and never read again.
 *
 * The pure half — the row shape, the parse and the line rendering — is `./turnJournal.ts`.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskIdentity } from "../ask/identity.js";
import { parseTurnJournalLine, type TurnJournalRow, turnJournalLine } from "./turnJournal.js";
import type { TurnRecordError } from "./turnRecordErrors.js";
import { appendTurnLine, askKeyOf, ledgerStreamText, type TurnLedgerOps } from "./turnRecordStore.js";

/** The turn journals, one ledger stream per ask. */
export interface TurnJournalPort {
  /** Append one row to the ask's journal. */
  readonly append: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
    readonly row: TurnJournalRow;
  }) => Promise<Result<void, TurnRecordError>>;
  /** Every row of the ask's journal that parses, in stream order. */
  readonly read: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<readonly TurnJournalRow[], TurnRecordError>>;
}

/**
 * The turn-journal port over one ledger.
 *
 * @param ledger the `slack-turn-journal` ledger's operations
 * @returns the port
 */
export function turnJournalPortOver({ ledger }: { ledger: TurnLedgerOps }): TurnJournalPort {
  return {
    append: ({ home, identity, row }) =>
      appendTurnLine({ home, ledger, line: turnJournalLine({ row }).trimEnd(), stream: askKeyOf({ identity }) }),
    read: async ({ home, identity }) => {
      const read = await ledgerStreamText({ home, ledger, stream: askKeyOf({ identity }) });
      if (read.isErr()) {
        return err(read.error);
      }
      const rows: TurnJournalRow[] = [];
      for (const line of read.value.text.split("\n")) {
        const row = parseTurnJournalLine({ line });
        if (row !== undefined) {
          rows.push(row);
        }
      }
      return ok(rows);
    },
  };
}

/**
 * Append one row to an ask's journal.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param row the row to append
 * @param turnRecords the turn records the journal port sits in
 * @returns nothing, or the store's refusal
 */
export async function appendTurnJournalRow({
  askIdentity,
  home,
  row,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  row: TurnJournalRow;
  turnRecords: { readonly journal: TurnJournalPort };
}): Promise<Result<void, TurnRecordError>> {
  return turnRecords.journal.append({ home, identity: askIdentity, row });
}

/**
 * Read one ask's whole journal back. An ask with no journal is an EMPTY journal — a turn that has never edited a
 * reviewed answer has nothing to say here, which is the ordinary case — but a store that cannot be reached refuses
 * rather than reading as empty.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @param turnRecords the turn records the journal port sits in
 * @returns every row that parsed, in stream order, or the outage
 */
export async function readTurnJournal({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: { readonly journal: TurnJournalPort };
}): Promise<Result<readonly TurnJournalRow[], TurnRecordError>> {
  return turnRecords.journal.read({ home, identity: askIdentity });
}
