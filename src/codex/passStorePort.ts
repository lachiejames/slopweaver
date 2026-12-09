/**
 * The store-backed Codex pass register: every pass's record and artifact written once into `codex_pass` and read
 * back from it, the ONLY authority for both. This module is the orchestration; every effect arrives through
 * {@link CodexPassStoreSeams}, so a unit test drives every branch over a plain in-memory fake (a seam, not a mock:
 * `.claude/rules/testing.md`). The Postgres half is `./passStoreRows.ts`.
 *
 * ## The exact bytes are the evidence, and the projection is not
 *
 * A row carries the record twice: `record_bytes`, its exact UTF-8, and `record`, a jsonb copy with each NUL stored
 * as U+FFFD for search (`../store/fleet/codexPass.ts`). Every read here decodes the bytes and never the copy. A row
 * whose bytes are NULL was imported before the column existed, so it refuses with `CODEX_PASS_IMPORT_REQUIRED`
 * naming the import that fills it, and a scan holding one refuses whole. Reading it as no pass would be the
 * false "no passes ran" this register exists to prevent — UNLESS it
 * carries a source-gone stamp (`../store/fleet/codexPassSourceGone.ts`): main never counted a removed directory, so
 * neither does the scan.
 *
 * Every operation opens one connection and always closes it. A seam that rejects rather than answering a Result is
 * still a step that did not finish, so it is `CODEX_PASS_STORE_UNAVAILABLE`, never an empty ledger.
 */
import { err, ok, type Result } from "#lib/result.js";

import { projectCodexPass } from "../store/fleet/codexPass.js";
import type { NewCodexPassRecord } from "../store/schema/runs.js";
import { withStoreConnection } from "../store/withConnection.js";
import { renderCodexArtifact } from "./artifact.js";
import { decodePassRecord, type LedgerScan } from "./ledgerStore.js";
import type { CodexPassPort } from "./passPort.js";
import {
  type CodexPassStoreError,
  CodexPassStoreErrors,
  type CodexPassStoreUnavailableError,
} from "./passStoreErrors.js";
import type { CodexArtifactRecord } from "./types.js";

/** One stored pass as a read returns it: its id and its exact bytes, either NULL on a row awaiting import. */
export interface StoredPassRow {
  readonly id: string;
  readonly recordBytes: Uint8Array | null;
  readonly artifactBytes: Uint8Array | null;
  /**
   * Whether the row is an unreadable sentinel the import left for a finished legacy pass whose record would not
   * project (`../store/fleet/codexPassSentinel.ts`): unreadable whatever its bytes say, for any id.
   */
  readonly unprojectable: boolean;
  /**
   * Whether this byte-less row carries a source-gone stamp, marking its `state:orchestration/<id>/` directory gone
   * (`../store/fleet/codexPassSourceGone.ts`): a pass main never counted, so the scan skips it and a read refuses
   * with `CODEX_PASS_SOURCE_GONE`, naming no command. Set only on a row whose byte columns are BOTH NULL
   * (`./passStoreRows.ts` decides it in SQL): a stamp on a byte-bearing row never hides it.
   */
  readonly sourceGone?: true;
}

/** The row operations one open connection offers, and the handle that closes it. */
export interface CodexPassRows {
  /**
   * Every pass, its id and record bytes, in id order, bar one holding record bytes but no artifact bytes: that pass
   * never finished publishing, as main's ledger skipped a directory with no `artifact.md`. A row holding neither
   * still comes back, for the scan to name as owing an import. The artifact bytes themselves are not read.
   */
  readonly readAll: () => Promise<Result<readonly StoredPassRow[], CodexPassStoreUnavailableError>>;
  /** One pass with both byte columns, or undefined when no row carries that id. */
  readonly readOne: (request: {
    readonly artifactId: string;
  }) => Promise<Result<StoredPassRow | undefined, CodexPassStoreUnavailableError>>;
  /** Insert unless the id exists; false when it did, which this writer then lost. */
  readonly insert: (request: {
    readonly row: NewCodexPassRecord;
  }) => Promise<Result<boolean, CodexPassStoreUnavailableError>>;
  readonly close: () => Promise<void>;
}

/** Every effect the store-backed register performs, injected so the orchestration is testable without one. */
export interface CodexPassStoreSeams {
  /** Open the store for one home, refusing with `CODEX_PASS_STORE_UNAVAILABLE` when it cannot be. */
  readonly connect: (request: {
    readonly home: string;
  }) => Promise<Result<CodexPassRows, CodexPassStoreUnavailableError>>;
}

/** Strict UTF-8: a stored byte sequence that is not UTF-8 is unreadable, never silently repaired. */
const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** A row's bytes as text, or undefined when they are not UTF-8. */
function textOf({ bytes }: { bytes: Uint8Array }): string | undefined {
  try {
    return UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}

/** The store refusal for a seam that rejected rather than answering a Result. */
function unavailable({ cause, doing }: { cause: unknown; doing: string }): CodexPassStoreUnavailableError {
  const reason = cause instanceof Error ? cause.message : "unknown failure";
  return CodexPassStoreErrors.storeUnavailable({ doing, reason });
}

/** Run one operation over a connection this function opens and always closes. */
async function withRows<T>({
  body,
  home,
  seams,
}: {
  body: (rows: CodexPassRows) => Promise<Result<T, CodexPassStoreError>>;
  home: string;
  seams: CodexPassStoreSeams;
}): Promise<Result<T, CodexPassStoreError>> {
  return withStoreConnection<CodexPassRows, T, CodexPassStoreError>({
    body,
    connect: () => seams.connect({ home }),
    unavailable,
  });
}

/**
 * Every stored pass folded into the ledger's scan: a record that will not decode, and every unreadable sentinel, is
 * counted unreadable, a byte-less row stamped source-gone (stamped by nothing in this repository) is skipped as main
 * skipped a removed directory, and any other byte-less row refuses the whole scan. The sentinel check comes first:
 * a sentinel row is unreadable even if it carries a stamp.
 *
 * @param rows every stored pass
 * @returns the scan, or the first row that still needs the pre-store import
 */
function scanStoredPasses({ rows }: { rows: readonly StoredPassRow[] }): Result<LedgerScan, CodexPassStoreError> {
  const records: CodexArtifactRecord[] = [];
  let unreadable = 0;
  for (const row of rows) {
    if (row.unprojectable) {
      unreadable += 1;
      continue;
    }
    if (row.recordBytes === null && row.sourceGone === true) {
      continue;
    }
    if (row.recordBytes === null) {
      return err(CodexPassStoreErrors.importRequired({ artifactId: row.id }));
    }
    const text = textOf({ bytes: row.recordBytes });
    const record = text === undefined ? undefined : decodePassRecord({ text });
    if (record === undefined) {
      unreadable += 1;
      continue;
    }
    records.push(record);
  }
  return ok({ records, unreadable });
}

/** One stored pass's record, over an open connection. */
async function recordRow({
  artifactId,
  rows,
}: {
  artifactId: string;
  rows: CodexPassRows;
}): Promise<Result<CodexArtifactRecord | undefined, CodexPassStoreError>> {
  const found = await rows.readOne({ artifactId });
  if (found.isErr()) {
    return err(found.error);
  }
  if (found.value === undefined) {
    return ok(undefined);
  }
  if (found.value.unprojectable) {
    return err(CodexPassStoreErrors.recordUnreadable({ artifactId }));
  }
  if (found.value.recordBytes === null && found.value.sourceGone === true) {
    return err(CodexPassStoreErrors.sourceGone({ artifactId }));
  }
  if (found.value.recordBytes === null) {
    return err(CodexPassStoreErrors.importRequired({ artifactId }));
  }
  const text = textOf({ bytes: found.value.recordBytes });
  const record = text === undefined ? undefined : decodePassRecord({ text });
  if (record === undefined) {
    return err(CodexPassStoreErrors.recordUnreadable({ artifactId }));
  }
  return ok(record);
}

/** One stored pass's artifact text, over an open connection. */
async function artifactRow({
  artifactId,
  rows,
}: {
  artifactId: string;
  rows: CodexPassRows;
}): Promise<Result<string | undefined, CodexPassStoreError>> {
  const found = await rows.readOne({ artifactId });
  if (found.isErr()) {
    return err(found.error);
  }
  if (found.value === undefined) {
    return ok(undefined);
  }
  if (found.value.unprojectable) {
    return err(CodexPassStoreErrors.recordUnreadable({ artifactId }));
  }
  if (found.value.recordBytes === null && found.value.sourceGone === true) {
    return err(CodexPassStoreErrors.sourceGone({ artifactId }));
  }
  if (found.value.recordBytes === null) {
    return err(CodexPassStoreErrors.importRequired({ artifactId }));
  }
  const bytes = found.value.artifactBytes;
  return ok(bytes === null ? undefined : textOf({ bytes }));
}

/**
 * A record's exact text, as every publish writes it: pretty-printed JSON with one trailing newline, the bytes the
 * legacy `record.json` held, so an imported row and a published one are compared byte for byte.
 *
 * @param record the complete pass record
 * @returns its text
 */
export function passRecordText({ record }: { record: CodexArtifactRecord }): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * The row a publish inserts: the searchable projection plus the exact bytes of both documents.
 *
 * @param record the complete pass record
 * @returns the row and the artifact text it carries, or why the record cannot become one
 */
export function publishedRowOf({
  record,
}: {
  record: CodexArtifactRecord;
}): Result<{ readonly row: NewCodexPassRecord; readonly artifactText: string }, CodexPassStoreError> {
  const recordText = passRecordText({ record });
  const artifactText = renderCodexArtifact({ record });
  const projected = projectCodexPass({
    artifactText,
    id: record.artifactId,
    path: `codex_pass ${record.artifactId}`,
    recordText,
  });
  if (projected.isErr()) {
    return err(CodexPassStoreErrors.unprojectable({ artifactId: record.artifactId, reason: projected.error.message }));
  }
  return ok({
    artifactText,
    row: {
      ...projected.value.row,
      artifactBytes: Buffer.from(artifactText, "utf8"),
      recordBytes: Buffer.from(recordText, "utf8"),
    },
  });
}

/**
 * A Codex pass port whose authority is the store rows, over whichever seams it is handed.
 *
 * @param seams the effects — production's are `./passStoreRows.ts`'s `productionCodexPassSeams`
 * @returns the port
 */
export function storeCodexPassPort({ seams }: { seams: CodexPassStoreSeams }): CodexPassPort {
  return {
    publish: async ({ home, record }) => {
      const published = publishedRowOf({ record });
      if (published.isErr()) {
        return err(published.error);
      }
      const { artifactText, row } = published.value;
      return withRows({
        body: async (rows) => {
          const inserted = await rows.insert({ row });
          if (inserted.isErr()) {
            return err(inserted.error);
          }
          return inserted.value
            ? ok({ artifactText })
            : err(CodexPassStoreErrors.idTaken({ artifactId: record.artifactId }));
        },
        home,
        seams,
      });
    },
    read: ({ artifactId, home }) => withRows({ body: (rows) => recordRow({ artifactId, rows }), home, seams }),
    readArtifact: ({ artifactId, home }) =>
      withRows({ body: (rows) => artifactRow({ artifactId, rows }), home, seams }),
    scan: ({ home }) =>
      withRows({
        body: async (rows) => {
          const all = await rows.readAll();
          if (all.isErr()) {
            return err(all.error);
          }
          return scanStoredPasses({ rows: all.value });
        },
        home,
        seams,
      }),
  };
}
