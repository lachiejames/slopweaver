/**
 * The supersession journal as a port over the `slack-supersessions` ledger.
 *
 * The journal exists to make an irreversible act (`chat.delete`) happen at most once per `(turnId, targetTs)`, so three
 * properties are the contract and not incidental:
 *
 * - **An intent is appended with a unique key** (`intent:<turnId>:<targetTs>`), so the database refuses a second intent
 *   for the pair. That closes the concurrent race a read-then-append guard could not: two processes driving the same
 *   turn at the same instant both read before either wrote, and one of their appends is now refused.
 * - **A ledger that cannot be fully READ is a refusal, never an empty journal.** A store outage is
 *   `SUPERSESSION_STORE_UNAVAILABLE` and a line the decoder cannot read is reported in `unreadable`; `atMostOnce.ts`
 *   refuses on either as it always refused on `JOURNAL_UNREADABLE`.
 * - **A row is judged on its intent, never its result** — unchanged, in `./journal.ts`.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  forEachLedgerPage,
  type LedgerOperations,
  type LedgerSeams,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
} from "../../../store/ledgerRegister.js";
import { type SupersessionError, SupersessionErrors } from "./errors.js";
import {
  type SupersessionEvent,
  type SupersessionIntent,
  type SupersessionResult,
  supersessionEventLine,
} from "./journal.js";
import { isBlankLine, parseSupersessionLine } from "./store.js";
import { supersessionImportFiles } from "./supersessionHomeImport.js";

/** The journal read back: the rows that decoded, and the 1-indexed positions of the lines that did not. */
export interface SupersessionLog {
  readonly events: readonly SupersessionEvent[];
  readonly unreadable: readonly number[];
}

/** The journal's whole surface. */
export interface SupersessionLogPort {
  /** Append the intent row; `ALREADY_ATTEMPTED` when this `(turnId, targetTs)` already journalled one. */
  readonly appendIntent: (request: {
    readonly home: string;
    readonly intent: SupersessionIntent;
  }) => Promise<Result<void, SupersessionError>>;
  /** Append a result row. */
  readonly appendResult: (request: {
    readonly home: string;
    readonly result: SupersessionResult;
  }) => Promise<Result<void, SupersessionError>>;
  /** Every row the journal holds, in order. */
  readonly read: (request: { readonly home: string }) => Promise<Result<SupersessionLog, SupersessionError>>;
}

/** The ledger operations the port is written over. */
export type SupersessionLedgerOperations = LedgerOperations<SupersessionError>;

/** The failure factories the store plumbing is handed, so every ledger failure is this domain's own. */
export const SUPERSESSION_LEDGER_ERRORS: LedgerSeams<SupersessionError>["errors"] = {
  // Rebuilt by `appendIntent` with the real instant, which only a read of the journal can supply.
  alreadyAppended: ({ uniqueKey }) => SupersessionErrors.alreadyAttempted({ intendedIso: "", ts: uniqueKey }),
  importUnreadable: ({ detail, source }) => SupersessionErrors.importUnreadable({ detail, source }),
  lineInvalid: ({ detail }) => SupersessionErrors.storeUnavailable({ doing: "append the row", reason: detail }),
  storeUnavailable: ({ doing, reason }) => SupersessionErrors.storeUnavailable({ doing, reason }),
};

/**
 * The unique key an intent row takes, so a pair journals at most one.
 *
 * @param intent the intent about to be appended
 * @returns the key
 */
function intentKey({ intent }: { intent: SupersessionIntent }): string {
  return `intent:${intent.turnId}:${intent.targetTs}`;
}

/**
 * Every row of the ledger in order, with the lines that would not decode counted by position.
 *
 * @param ledger the ledger's operations
 * @param home the state home
 * @returns the journal, or the refusal
 */
async function readJournal({
  ledger,
  home,
}: {
  ledger: SupersessionLedgerOperations;
  home: string;
}): Promise<Result<SupersessionLog, SupersessionError>> {
  const events: SupersessionEvent[] = [];
  const unreadable: number[] = [];
  let position = 0;
  const visited = await forEachLedgerPage({
    home,
    ledger,
    pageSize: 1000,
    stream: undefined,
    visit: (page) => {
      for (const stored of page) {
        position += 1;
        const text = ledgerLineText({ line: stored.line });
        const row = text === undefined ? undefined : parseSupersessionLine({ line: text });
        if (row !== undefined) {
          events.push(row);
        } else if (text === undefined || !isBlankLine({ line: text })) {
          unreadable.push(position);
        }
      }
    },
  });
  if (visited.isErr()) {
    return err(visited.error);
  }
  return ok({ events, unreadable });
}

/**
 * The journal port over whichever ledger operations it is handed.
 *
 * @param ledger the `slack-supersessions` ledger's operations
 * @returns the port
 */
export function supersessionLogPortOver({ ledger }: { ledger: SupersessionLedgerOperations }): SupersessionLogPort {
  return {
    appendIntent: async ({ home, intent }) => {
      const appended = await ledger.append({
        home,
        line: supersessionEventLine({ event: intent }),
        stream: "",
        uniqueKey: intentKey({ intent }),
      });
      if (appended.isOk()) {
        return ok(undefined);
      }
      if (appended.error.code !== "ALREADY_ATTEMPTED") {
        return err(appended.error);
      }
      const journal = await readJournal({ home, ledger });
      if (journal.isErr()) {
        return err(journal.error);
      }
      const earlier = journal.value.events.find(
        (event) =>
          event.kind === "supersession-intended" &&
          event.turnId === intent.turnId &&
          event.targetTs === intent.targetTs,
      );
      // The earlier intent is the row the unique key refused against, so a read that cannot find it names the stale
      // key honestly rather than inventing an instant: the attempted turn's own instant stands in for "unknown".
      let intendedIso = intent.tsIso;
      if (earlier !== undefined) {
        intendedIso = earlier.tsIso;
      }
      return err(SupersessionErrors.alreadyAttempted({ intendedIso, ts: intent.targetTs }));
    },
    appendResult: async ({ home, result }) => {
      const appended = await ledger.append({
        home,
        line: supersessionEventLine({ event: result }),
        stream: "",
        uniqueKey: undefined,
      });
      return appended.isErr() ? err(appended.error) : ok(undefined);
    },
    read: ({ home }) => readJournal({ home, ledger }),
  };
}

/**
 * The production journal: the store the home selects, the old file imported once.
 *
 * @returns the port the turn's poster is handed
 */
export function supersessionLogPort(): SupersessionLogPort {
  return supersessionLogPortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        errors: SUPERSESSION_LEDGER_ERRORS,
        importFiles: supersessionImportFiles,
        ledger: "slack-supersessions",
      }),
    }),
  });
}
