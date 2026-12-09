/**
 * Writing projected Codex passes into `codex_pass`, keyed on the artifact id a pass already has.
 *
 * A pass's record is written once and never edited, so the only `DO UPDATE` fills a row imported before the
 * exact-bytes columns existed — where BOTH byte columns are NULL — and nothing else. Every row is then read back and
 * its exact bytes compared: one already holding different bytes is named DIVERGED and overwritten on neither side,
 * because a gate reads those bytes and two different documents under one id is a question for a person, not a
 * merge. The rest of the fleet's writes, and why every one is batched, are in `./store.ts`.
 */
import { inArray, sql } from "drizzle-orm";

import { err, ok, type Result } from "../../lib/result.js";
import type { StoreClient } from "../client.js";
import { type StoreError, StoreErrors } from "../errors.js";
import { codexPassTable, type NewCodexPassRecord } from "../schema/runs.js";

import { batched } from "./store.js";

/** What one Codex import wrote, filled and refused to call the same pass. */
export interface CodexPassImport {
  /** Rows the store did not hold at all. */
  readonly written: number;
  /** Rows imported before the exact-bytes columns existed, whose NULL bytes this import filled. */
  readonly filled: number;
  /** Rows whose stored bytes differ from the pre-store files, by id, with which columns differ. Neither side is touched. */
  readonly diverged: readonly { readonly id: string; readonly columns: readonly string[] }[];
}

/** The two byte columns one pass row holds, as stored or as imported. */
interface PassBytes {
  readonly artifactBytes: Uint8Array | null;
  readonly recordBytes: Uint8Array | null;
}

/** Whether two nullable byte columns hold the same bytes, NULL equal only to NULL. */
function sameBytes({ stored, source }: { stored: Uint8Array | null; source: Uint8Array | null }): boolean {
  if (stored === null || source === null) {
    return stored === source;
  }
  return Buffer.compare(stored, source) === 0;
}

/** A projected row's bytes as the column holds them: absent and NULL are one thing. */
function sourceBytes({ bytes }: { bytes: Buffer | null | undefined }): Buffer | null {
  if (bytes === undefined) {
    return null;
  }
  return bytes;
}

/** The byte columns on which a stored row differs from the row the import carried, in a fixed order. */
function divergentColumns({ held, row }: { held: PassBytes; row: NewCodexPassRecord }): string[] {
  const columns: string[] = [];
  if (!sameBytes({ source: sourceBytes({ bytes: row.recordBytes }), stored: held.recordBytes })) {
    columns.push("record bytes");
  }
  if (!sameBytes({ source: sourceBytes({ bytes: row.artifactBytes }), stored: held.artifactBytes })) {
    columns.push("artifact bytes");
  }
  return columns;
}

/** Insert one batch, filling only a row with no bytes yet; counts what was inserted against what was filled. */
async function upsertBatch({
  batch,
  client,
}: {
  batch: readonly NewCodexPassRecord[];
  client: StoreClient;
}): Promise<{ filled: number; written: number }> {
  const landed = await client.db
    .insert(codexPassTable)
    .values([...batch])
    .onConflictDoUpdate({
      set: { artifactBytes: sql`excluded.artifact_bytes`, recordBytes: sql`excluded.record_bytes` },
      // Both columns NULL, never one: a row holding artifact bytes alone keeps them, and the read-back names it.
      setWhere: sql`${codexPassTable.recordBytes} IS NULL AND ${codexPassTable.artifactBytes} IS NULL`,
      target: codexPassTable.id,
    })
    // `xmax = 0` is Postgres's own mark of a row this statement INSERTED rather than updated.
    .returning({ id: codexPassTable.id, inserted: sql<boolean>`(xmax = 0)` });
  return {
    filled: landed.filter((row) => !row.inserted).length,
    written: landed.filter((row) => row.inserted).length,
  };
}

/** Read one batch back and name every row whose stored bytes are not the bytes the import carried. */
async function divergedIn({
  batch,
  client,
}: {
  batch: readonly NewCodexPassRecord[];
  client: StoreClient;
}): Promise<{ id: string; columns: string[] }[]> {
  const stored = await client.db
    .select({
      artifactBytes: codexPassTable.artifactBytes,
      id: codexPassTable.id,
      recordBytes: codexPassTable.recordBytes,
    })
    .from(codexPassTable)
    .where(
      inArray(
        codexPassTable.id,
        batch.map((row) => row.id),
      ),
    );
  const storedById = new Map(stored.map((row) => [row.id, row]));
  return batch
    .map((row) => ({ columns: divergentColumns({ held: storedById.get(row.id)!, row }), id: row.id }))
    .filter(({ columns }) => columns.length > 0);
}

/**
 * Write Codex passes, then read every one back and compare its exact bytes.
 *
 * @param client an open store connection
 * @param rows every projected pass, carrying the pre-store files' exact bytes
 * @returns how many rows were written and filled and which diverged, or the typed database failure
 */
export async function importCodexPasses({
  client,
  rows,
}: {
  client: StoreClient;
  rows: readonly NewCodexPassRecord[];
}): Promise<Result<CodexPassImport, StoreError>> {
  try {
    let written = 0;
    let filled = 0;
    const diverged: { id: string; columns: string[] }[] = [];
    for (const batch of batched({ rows })) {
      const landed = await upsertBatch({ batch, client });
      written += landed.written;
      filled += landed.filled;
      diverged.push(...(await divergedIn({ batch, client })));
    }
    return ok({ diverged, filled, written });
  } catch (cause) {
    return err(StoreErrors.queryFailed({ cause, what: `import ${String(rows.length)} Codex pass(es)` }));
  }
}
