/**
 * The door to the drawdown journal — the store's `claude_drawdown_event` table — and the failures it reports. The
 * effectful half, the statements and the one-time import of the retired `claude-accounts/drawdown.jsonl`, is
 * `./drawdownJournalStoreRows.ts`, which {@link claudeDrawdownJournalPort} imports only on first use, so a reader that
 * never touches the journal never loads the database client.
 *
 * ## A store outage is a refusal, never the retired file
 *
 * Once the import marker stands, the file is never read again. No selection, an unreachable store, a failed
 * statement: every one is `CLAUDE_DRAWDOWN_STORE_UNAVAILABLE`, and every reader treats it as it treated a journal it
 * could not open — the baseline is unknowable, so nothing is judged against an empty history.
 *
 * ## Every write path imports first
 *
 * `read`, `append` and `claimInvestigation` each make sure the retired file was imported before they touch the table,
 * so a live append can never strand the file's history behind rows that are no longer empty. `peek` alone skips
 * the import: a `--dry-run` tick reads with it and so creates nothing.
 *
 * `home` is REQUIRED on every call, never defaulted: the journal is the baseline the fleet is judged by, and a test
 * that reached the operator's store would skew it.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { err, type Result } from "#lib/result.js";

import type { DrawdownInvestigationAttempt, DrawdownJournalEvent, DrawdownJournalRead } from "./drawdownJournal.js";

/**
 * The store could not be selected, reached or queried. Nothing was read or written.
 *
 * @internal
 */
export interface ClaudeDrawdownStoreUnavailableError {
  readonly code: "CLAUDE_DRAWDOWN_STORE_UNAVAILABLE";
  readonly message: string;
}

/**
 * The retired `drawdown.jsonl` is there and could not be read whole, so it was not imported and nothing was written.
 *
 * @internal
 */
export interface ClaudeDrawdownImportUnreadableError {
  readonly code: "CLAUDE_DRAWDOWN_IMPORT_UNREADABLE";
  readonly message: string;
}

/**
 * A stored row does not decode, or its columns disagree with its event: the table is the authority, so the read is
 * refused rather than counted as a malformed legacy line.
 *
 * @internal
 */
export interface ClaudeDrawdownStoredEventInvalidError {
  readonly code: "CLAUDE_DRAWDOWN_STORED_EVENT_INVALID";
  readonly message: string;
}

/** Why the drawdown journal could not be read or written. */
export type ClaudeDrawdownError =
  ClaudeDrawdownStoreUnavailableError | ClaudeDrawdownImportUnreadableError | ClaudeDrawdownStoredEventInvalidError;

/** The factory every refusal in this domain goes through. */
export const ClaudeDrawdownErrors = {
  importUnreadable: ({ path, reason }: { path: string; reason: string }): ClaudeDrawdownImportUnreadableError => ({
    code: "CLAUDE_DRAWDOWN_IMPORT_UNREADABLE",
    message: `the retired drawdown journal at ${path} could not be read, so it was not imported into the store (${reason})`,
  }),
  storedEventInvalid: ({
    importKey,
    detail,
  }: {
    importKey: string;
    detail: string;
  }): ClaudeDrawdownStoredEventInvalidError => ({
    code: "CLAUDE_DRAWDOWN_STORED_EVENT_INVALID",
    message: `the store's drawdown journal row ${importKey} is not a journal event (${detail})`,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): ClaudeDrawdownStoreUnavailableError => ({
    code: "CLAUDE_DRAWDOWN_STORE_UNAVAILABLE",
    message:
      `this install keeps the Claude drawdown journal in the store, and the store could not ${doing} ` +
      `(\`slopweaver store status\` says what it is doing). The store said: ${reason}`,
  }),
} as const;

/** Whether this call's attempt is the one that will open the investigation. */
export type DrawdownInvestigationClaim = "claimed" | "already-claimed";

/** The one door every reader and writer of the drawdown journal goes through. */
export interface ClaudeDrawdownJournalPort {
  /** Every event in replay order, with the count of malformed lines the import kept; imports the retired file first. */
  readonly read: (request: { readonly home: string }) => Promise<Result<DrawdownJournalRead, ClaudeDrawdownError>>;
  /** The table as it stands, never importing: what a `--dry-run` tick reads, so it creates nothing. */
  readonly peek: (request: { readonly home: string }) => Promise<Result<DrawdownJournalRead, ClaudeDrawdownError>>;
  /** Append events in order, in one transaction. */
  readonly append: (request: {
    readonly home: string;
    readonly events: readonly DrawdownJournalEvent[];
  }) => Promise<Result<undefined, ClaudeDrawdownError>>;
  /** Insert an investigation attempt iff no attempt for its incident exists — the database settles a race. */
  readonly claimInvestigation: (request: {
    readonly home: string;
    readonly event: DrawdownInvestigationAttempt;
  }) => Promise<Result<DrawdownInvestigationClaim, ClaudeDrawdownError>>;
}

/** The production loader: the store half of this port, imported on first use. */
async function loadStorePort(): Promise<ClaudeDrawdownJournalPort> {
  const module = await import("./drawdownJournalStoreRows.js");
  return module.productionClaudeDrawdownJournalPort();
}

/**
 * The port the drawdown journal is reached through: the store, its module loaded on the first call. Only
 * composition roots call this.
 *
 * It never REJECTS: a module that fails to load or an operation that throws is answered as
 * `CLAUDE_DRAWDOWN_STORE_UNAVAILABLE`.
 *
 * @param load where the store half comes from — the lazy import in production, a plain function in a test
 * @returns the port every production reader and writer uses
 */
export function claudeDrawdownJournalPort({
  load = loadStorePort,
}: { load?: () => Promise<ClaudeDrawdownJournalPort> } = {}): ClaudeDrawdownJournalPort {
  let loaded: Promise<ClaudeDrawdownJournalPort> | undefined;
  const loadOnce = (): Promise<ClaudeDrawdownJournalPort> => {
    if (loaded !== undefined) {
      return loaded;
    }
    const loading = Promise.resolve().then(load);
    loaded = loading;
    return loading;
  };
  const settled = async <T>({
    doing,
    operation,
  }: {
    doing: string;
    operation: (port: ClaudeDrawdownJournalPort) => Promise<Result<T, ClaudeDrawdownError>>;
  }): Promise<Result<T, ClaudeDrawdownError>> => {
    try {
      return await operation(await loadOnce());
    } catch (cause) {
      return err(ClaudeDrawdownErrors.storeUnavailable({ doing, reason: errorMessage({ error: cause }) }));
    }
  };
  return {
    append: (request) => settled({ doing: "be written", operation: (port) => port.append(request) }),
    claimInvestigation: (request) =>
      settled({ doing: "be written", operation: (port) => port.claimInvestigation(request) }),
    peek: (request) => settled({ doing: "be read", operation: (port) => port.peek(request) }),
    read: (request) => settled({ doing: "be read", operation: (port) => port.read(request) }),
  };
}
