/**
 * The Postgres half of the store-backed Codex pass register: open the store, and the three statements over
 * `codex_pass`. `./passStorePort.ts` owns every decision; this module only speaks SQL.
 *
 * Every connection comes from `connectStore`, the checked entrance that refuses a missing selection, a remote host
 * and a database whose migrations this checkout does not carry, and every failure becomes
 * `CODEX_PASS_STORE_UNAVAILABLE`, never an empty answer. The insert is `ON CONFLICT DO NOTHING ... RETURNING`, so a
 * lost race answers `false` rather than overwriting the winner.
 */
import { asc, eq, sql } from "drizzle-orm";

import { err, ok, type Result } from "#lib/result.js";

import { connectStore, type StoreClient } from "../store/client.js";
import { UNPROJECTABLE_PASS_OUTCOME } from "../store/fleet/codexPassSentinel.js";
import { SOURCE_GONE_STAMPED_SQL } from "../store/fleet/codexPassSourceGone.js";
import { codexPassTable, type NewCodexPassRecord } from "../store/schema/runs.js";
import { isStoredPassIdShape } from "./ledgerStore.js";
import { CodexPassStoreErrors, type CodexPassStoreUnavailableError } from "./passStoreErrors.js";
import type { CodexPassRows, CodexPassStoreSeams, StoredPassRow } from "./passStorePort.js";

/**
 * Run one statement, turning a throw into the typed store refusal.
 *
 * @param doing what the statement was for, finishing "the store could not …"
 * @param statement the statement to run
 * @returns what it answered, or the refusal
 */
async function attempt<T>({
  doing,
  statement,
}: {
  doing: string;
  statement: () => Promise<T>;
}): Promise<Result<T, CodexPassStoreUnavailableError>> {
  try {
    return ok(await statement());
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "unknown failure";
    return err(CodexPassStoreErrors.storeUnavailable({ doing, reason }));
  }
}

/**
 * Whether a row is SOURCE-GONE: both byte columns NULL and its `record` carrying a source-gone stamp, stamped by
 * nothing in this repository, in its one exact shape. A stamp on a row holding either byte column means nothing, so no byte-bearing row can
 * ever be hidden by one, and a source record's own key of that name is no stamp.
 */
const SOURCE_GONE = sql<boolean>`(${codexPassTable.recordBytes} IS NULL AND ${codexPassTable.artifactBytes} IS NULL AND ${sql.raw(SOURCE_GONE_STAMPED_SQL)})`;

/** A selected row as a read returns it, its sentinel marker read off the outcome column. */
function storedRowOf({
  row,
}: {
  row: {
    id: string;
    outcome: string;
    recordBytes: Uint8Array | null;
    artifactBytes: Uint8Array | null;
    sourceGone: boolean;
  };
}): StoredPassRow {
  return {
    artifactBytes: row.artifactBytes,
    id: row.id,
    recordBytes: row.recordBytes,
    unprojectable: row.outcome === UNPROJECTABLE_PASS_OUTCOME,
    ...(row.sourceGone ? { sourceGone: true } : {}),
  };
}

/**
 * The row operations over one open client.
 *
 * @param client the open store connection
 * @returns the operations, and the close the caller owns
 */
export function codexPassRowsOver({ client }: { client: StoreClient }): CodexPassRows {
  return {
    close: () => client.close(),
    insert: ({ row }: { row: NewCodexPassRecord }) =>
      attempt({
        doing: "record the Codex pass",
        statement: async () => {
          const inserted = await client.db
            .insert(codexPassTable)
            .values(row)
            .onConflictDoNothing({ target: codexPassTable.id })
            .returning({ id: codexPassTable.id });
          return inserted.length > 0;
        },
      }),
    readAll: () =>
      attempt({
        doing: "read the Codex passes",
        statement: async (): Promise<readonly StoredPassRow[]> => {
          // A record without its artifact never finished publishing, so it is never evidence (main's ledger rule). A
          // row holding neither predates kept bytes and still reaches the scan, which names it as owing an import.
          const rows = await client.db
            .select({
              id: codexPassTable.id,
              outcome: codexPassTable.outcome,
              recordBytes: codexPassTable.recordBytes,
              sourceGone: SOURCE_GONE,
            })
            .from(codexPassTable)
            .where(sql`${codexPassTable.artifactBytes} IS NOT NULL OR ${codexPassTable.recordBytes} IS NULL`)
            .orderBy(asc(codexPassTable.id));
          return rows.map((row) => storedRowOf({ row: { ...row, artifactBytes: null } }));
        },
      }),
    readOne: ({ artifactId }: { artifactId: string }) =>
      attempt({
        doing: `read Codex pass ${artifactId}`,
        statement: async (): Promise<StoredPassRow | undefined> => {
          if (!isStoredPassIdShape({ artifactId })) {
            return undefined;
          }
          const rows = await client.db
            .select({
              artifactBytes: codexPassTable.artifactBytes,
              id: codexPassTable.id,
              outcome: codexPassTable.outcome,
              recordBytes: codexPassTable.recordBytes,
              sourceGone: SOURCE_GONE,
            })
            .from(codexPassTable)
            .where(eq(codexPassTable.id, artifactId))
            .limit(1);
          return rows.map((row) => storedRowOf({ row }))[0];
        },
      }),
  };
}

/**
 * Open the store a home selects, as the Codex pass register's row operations.
 *
 * @param home the Slopweaver home whose store selection is read
 * @returns the row operations, or `CODEX_PASS_STORE_UNAVAILABLE` carrying the store's own refusal
 */
async function connectCodexPassRows({
  home,
}: {
  home: string;
}): Promise<Result<CodexPassRows, CodexPassStoreUnavailableError>> {
  const client = await connectStore({ home });
  if (client.isErr()) {
    return err(CodexPassStoreErrors.storeUnavailable({ doing: "be opened", reason: client.error.message }));
  }
  return ok(codexPassRowsOver({ client: client.value }));
}

/**
 * The production seams: the real store.
 *
 * @returns the seams `codexPassPort()` runs over
 */
export function productionCodexPassSeams(): CodexPassStoreSeams {
  return { connect: connectCodexPassRows };
}
