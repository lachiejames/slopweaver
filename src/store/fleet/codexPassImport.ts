/**
 * Writing projected Codex passes into `codex_pass`, keyed on the artifact id a pass already has.
 *
 * A pass's record is written once and never edited, so the only `DO UPDATE` replaces a row the import itself left
 * standing in for one: a row imported before the exact-bytes columns existed (BOTH byte columns NULL), or an
 * unreadable sentinel (`./codexPassSentinel.ts`), which the row of a since-fixed record replaces whole. Every row is
 * then read back and its exact bytes compared: one already holding different bytes is named DIVERGED and overwritten
 * on neither side, because a gate reads those bytes and two different documents under one id is a question for a
 * person, not a merge. The rest of the fleet's writes, and why every one is batched, are in `./store.ts`.
 */
import { and, eq, inArray, isNull, notInArray, type SQL, sql } from "drizzle-orm";

import { err, ok, type Result } from "../../lib/result.js";
import type { StoreClient } from "../client.js";
import { type StoreError, StoreErrors } from "../errors.js";
import { codexPassTable, type NewCodexPassRecord } from "../schema/runs.js";

import { UNPROJECTABLE_PASS_OUTCOME } from "./codexPassSentinel.js";
import { SOURCE_GONE_KEY } from "./codexPassSourceGone.js";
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

/**
 * Insert one batch, replacing only a row the import left standing in for one; counts what was inserted against what
 * was filled. A sentinel rewritten as a sentinel (the legacy record is still broken) is neither.
 */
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
      // Every column, not only the bytes: a sentinel replaced by a fixed record takes the record's projection too,
      // and a pre-bytes row's projection came from these same files.
      set: {
        artifact: sql`excluded.artifact`,
        artifactBytes: sql`excluded.artifact_bytes`,
        baseSha: sql`excluded.base_sha`,
        branch: sql`excluded.branch`,
        createdAt: sql`excluded.created_at`,
        diffSha256: sql`excluded.diff_sha256`,
        elapsedMs: sql`excluded.elapsed_ms`,
        headSha: sql`excluded.head_sha`,
        mode: sql`excluded.mode`,
        model: sql`excluded.model`,
        outcome: sql`excluded.outcome`,
        pass: sql`excluded.pass`,
        property: sql`excluded.property`,
        propertyId: sql`excluded.property_id`,
        record: sql`excluded.record`,
        recordBytes: sql`excluded.record_bytes`,
        repoRoot: sql`excluded.repo_root`,
      },
      // Both byte columns NULL, never one: a row holding artifact bytes alone keeps them, and the read-back names it.
      setWhere: sql`(${codexPassTable.recordBytes} IS NULL AND ${codexPassTable.artifactBytes} IS NULL) OR ${codexPassTable.outcome} = ${UNPROJECTABLE_PASS_OUTCOME}`,
      target: codexPassTable.id,
    })
    // `xmax = 0` is Postgres's own mark of a row this statement INSERTED rather than updated.
    .returning({ id: codexPassTable.id, inserted: sql<boolean>`(xmax = 0)`, outcome: codexPassTable.outcome });
  return {
    filled: landed.filter((row) => !row.inserted && row.outcome !== UNPROJECTABLE_PASS_OUTCOME).length,
    written: landed.filter((row) => row.inserted).length,
  };
}

/**
 * Delete every unreadable sentinel THIS HOME's latest import did not build again, so a fixed or removed legacy record
 * stops refusing. Only sentinels are ever deleted, and only the importing home's: a row holding a real record is never
 * touched here, and neither is another home's sentinel in a store several homes share, since its record still stands.
 *
 * @param client an open store connection
 * @param home the importing home, matched against the home each sentinel names in its record
 * @param keep the ids of the sentinels the latest import built, which stay
 * @returns how many sentinels were deleted, or the typed database failure
 */
export async function clearStaleSentinels({
  client,
  home,
  keep,
}: {
  client: StoreClient;
  home: string;
  keep: readonly string[];
}): Promise<Result<number, StoreError>> {
  const isSentinel = and(
    eq(codexPassTable.outcome, UNPROJECTABLE_PASS_OUTCOME),
    sql`${codexPassTable.record} ->> 'home' = ${home}`,
  );
  try {
    const deleted = await client.db
      .delete(codexPassTable)
      .where(keep.length === 0 ? isSentinel : and(isSentinel, notInArray(codexPassTable.id, [...keep])))
      .returning({ id: codexPassTable.id });
    return ok(deleted.length);
  } catch (cause) {
    return err(StoreErrors.queryFailed({ cause, what: "clear stale Codex pass sentinels" }));
  }
}

/**
 * The rows a retirement would stamp: both byte columns NULL, no stamp yet, and no UUID directory in the tree read.
 *
 * @param present the pass ids the tree holds a directory for, lowercased
 * @returns the predicate, shared by the pre-write count and the stamping transaction
 */
function sourceGoneCandidates({ present }: { present: readonly string[] }): SQL | undefined {
  const byteless = and(
    isNull(codexPassTable.recordBytes),
    isNull(codexPassTable.artifactBytes),
    sql`NOT coalesce(jsonb_exists(${codexPassTable.record}, ${SOURCE_GONE_KEY}), false)`,
  );
  if (present.length === 0) {
    return byteless;
  }
  // One text parameter however many directories there are, so the statement never outgrows a bind-parameter limit.
  // Compared as text, so an id that is somehow not a UUID can never fail a cast and abort the import.
  return and(byteless, sql`NOT (${codexPassTable.id}::text = ANY(string_to_array(${present.join(",")}, ',')))`);
}

/**
 * Count the rows a retirement would stamp, BEFORE the import writes anything, so `--expect-retired` can refuse the
 * whole leg on a wrong count with nothing written. The present ids are excluded, so the fill cannot change this set.
 *
 * @param client an open store connection
 * @param present the pass ids this home's tree holds a directory for
 * @returns the count, or the typed database failure
 */
export async function countSourceGone({
  client,
  present,
}: {
  client: StoreClient;
  present: readonly string[];
}): Promise<Result<number, StoreError>> {
  try {
    const [counted] = await client.db
      .select({ n: sql<number>`count(*)::int` })
      .from(codexPassTable)
      .where(sourceGoneCandidates({ present }));
    return ok(counted!.n);
  } catch (cause) {
    return err(StoreErrors.queryFailed({ cause, what: "count Codex passes whose legacy directory is gone" }));
  }
}

/** What one retirement did: rows stamped, or a count that did not match the operator's and so wrote nothing. */
export type SourceGoneRetirement =
  | { readonly kind: "retired"; readonly retired: number }
  | { readonly kind: "mismatch"; readonly expected: number; readonly found: number };

/**
 * Retire every byte-less row this home's legacy tree holds no directory for: stamp it source-gone
 * (`./codexPassSourceGone.ts`), naming this home and the instant it judged. Only a row with BOTH byte columns NULL and
 * no stamp yet is touched, so a rerun stamps nothing new and a filled row is never retired. A row whose directory is
 * present is left for the fill, which replaces its `record` whole and so drops any stamp it carried.
 *
 * @param client an open store connection
 * @param home the importing home, recorded in the stamp
 * @param judgedAtIso when the import judged the rows, recorded in the stamp
 * @param present the pass ids this home's tree holds a directory for, finished or not
 * @param expected the count the operator expects, from `--expect-retired`: the candidates are counted inside the
 *   same transaction first, and on any other count nothing is written
 * @returns how many rows were retired, or the count that did not match with nothing written, or the typed failure
 */
export async function retireSourceGone({
  client,
  expected,
  home,
  judgedAtIso,
  present,
}: {
  client: StoreClient;
  expected: number | undefined;
  home: string;
  judgedAtIso: string;
  present: readonly string[];
}): Promise<Result<SourceGoneRetirement, StoreError>> {
  const stamp = JSON.stringify({ [SOURCE_GONE_KEY]: { home, judgedAtIso } });
  const candidates = sourceGoneCandidates({ present });
  try {
    return ok(
      await client.db.transaction(
        async (tx): Promise<SourceGoneRetirement> => {
          const [counted] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(codexPassTable)
            .where(candidates);
          const found = counted!.n;
          if (expected !== undefined && found !== expected) {
            return { expected, found, kind: "mismatch" };
          }
          const retired = await tx
            .update(codexPassTable)
            .set({ record: sql`coalesce(${codexPassTable.record}, '{}'::jsonb) || ${stamp}::jsonb` })
            .where(candidates)
            .returning({ id: codexPassTable.id });
          return { kind: "retired", retired: retired.length };
        },
        // One snapshot for the count and the update: a concurrent fill aborts the retirement rather than letting it
        // commit a set other than the one counted.
        { isolationLevel: "repeatable read" },
      ),
    );
  } catch (cause) {
    return err(StoreErrors.queryFailed({ cause, what: "retire Codex passes whose legacy directory is gone" }));
  }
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
