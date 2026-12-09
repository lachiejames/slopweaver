/**
 * The console's one write to the store: a failed sync's row, appended to the `console-sync-failures` ledger as ONE
 * physical line (`src/store/schema/ledgerLine.ts`), which `src/live/consoleSyncFailureStore.ts` reads for the
 * `console-sync-failed` monitor.
 *
 * `site/` never imports `src/`, so this is one parameterised statement over Postgres.js rather than the CLI's drizzle
 * adapter, against the store {@link selectConsoleStoreUrl} selects — the very selection the Queue's listener makes
 * (`./storeQueuePostgres.ts`, the other module here that opens Postgres). The `line` column is `bytea`, so the row
 * goes as its UTF-8 bytes. Nothing here imports the retired `live/` file: the CLI reader's first read does that, and
 * a row inserted before it takes a lower `seq` than the history it imports — harmless, because the monitor orders by
 * the instant each row carries.
 *
 * The connection string is handed to the driver and never logged or returned; a refusal carries the driver's message,
 * which for a store on this machine names a loopback address at most.
 */
import { err, ok, type Result } from "neverthrow";
import postgres from "postgres";

import type { StoreQueueSelectionError } from "./storeQueueCore";
import type { StoreSecretUnreadableError } from "./storeQueueFailure";
import { selectConsoleStoreUrl } from "./storeQueuePostgres";

/** How long the driver may take to connect before the insert counts as failed, in seconds. */
const CONNECT_TIMEOUT_S = 10;

/** How long an end waits for the in-flight insert before destroying the connection, in seconds. */
const END_TIMEOUT_S = 5;

/** The store was selected and would not take the row. */
export interface ConsoleSyncFailureInsertFailedError {
  readonly code: "CONSOLE_SYNC_FAILURE_INSERT_FAILED";
  readonly message: string;
}

/** Why the store did not take a failed sync's row. */
export type ConsoleSyncFailureInsertError =
  ConsoleSyncFailureInsertFailedError | StoreQueueSelectionError | StoreSecretUnreadableError;

/** The insert's own refusal. */
export const ConsoleSyncFailureInsertErrors = {
  insertFailed: ({ cause }: { cause: unknown }): ConsoleSyncFailureInsertFailedError => ({
    code: "CONSOLE_SYNC_FAILURE_INSERT_FAILED",
    message: `the store would not take the row: ${cause instanceof Error ? cause.message : String(cause)}`,
  }),
} as const;

/**
 * Append one row to the `console-sync-failures` ledger. Never throws.
 *
 * @param line the row as one line of JSON, with no newline
 * @param home the state home whose store secret is read; this console's own by default
 * @returns `ok` once the row is committed, else why the store did not take it
 */
export async function insertConsoleSyncFailureLine({
  line,
  home,
}: {
  line: string;
  home?: string;
}): Promise<Result<null, ConsoleSyncFailureInsertError>> {
  const selected = selectConsoleStoreUrl({ home });
  if (selected.isErr()) {
    return err(selected.error);
  }
  const sql = postgres(selected.value, { connect_timeout: CONNECT_TIMEOUT_S, max: 1, onnotice: () => undefined });
  try {
    await sql`insert into ledger_line (ledger, line) values ('console-sync-failures', ${Buffer.from(line, "utf8")})`;
    return ok(null);
  } catch (cause: unknown) {
    return err(ConsoleSyncFailureInsertErrors.insertFailed({ cause }));
  } finally {
    // An end that fails leaves nothing to retry: the driver destroys the socket by its timeout either way.
    await sql.end({ timeout: END_TIMEOUT_S }).catch(() => undefined);
  }
}
