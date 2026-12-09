/**
 * The Postgres half of the ledgers (`./ledgerRegister.ts`): the `ledger_line` statements one open connection runs for
 * ONE ledger, and the row shapes they answer in. The orchestration — the one-time import, the at-most-once append,
 * the refusals — is that module's; this one only speaks SQL.
 *
 * Every statement goes through Drizzle's parameterised builders, and every throw becomes a {@link StoreStepFailure},
 * never an empty answer. Stream names are ordered under the `"C"` collation, byte order, so the in-memory fake
 * (`src/__tests__/ledgerFake.ts`) orders exactly as Postgres does.
 */
import { and, asc, desc, eq, gt, isNotNull, max, type SQL, sql } from "drizzle-orm";

import type { Result } from "#lib/result.js";

import type { StoreClient, StoreWriter } from "./client.js";
import { type LedgerImportLine, type LedgerOffsetCursor, offsetCursorRows } from "./ledgerImport.js";
import { type ImportOnceRows, type ImportSource, type StoreStepFailure, storeStep } from "./registerImport.js";
import { importOnceScopedRowsOver } from "./registerImportRows.js";
import { homeFileImportTable } from "./schema/homeFileImport.js";
import { type KeyedRegisterId, keyedRegisterTable } from "./schema/keyedRegister.js";
import { type LedgerId, ledgerLineTable } from "./schema/ledgerLine.js";

/** One stored line, its bytes undecoded. */
export interface StoredLedgerLine {
  readonly seq: number;
  readonly stream: string;
  readonly line: Buffer;
  readonly recordedAt: Date;
  /** The line's number in the legacy file it was imported from; null on a line appended since. */
  readonly importLineNumber: number | null;
}

/**
 * A companion keyed register a ledger's import fills in the SAME transaction: legacy byte-offset cursors over the
 * ledger's files, which only mean something once the lines they counted have their `seq`.
 */
export interface LedgerCompanionClaim {
  readonly register: KeyedRegisterId;
  readonly source: ImportSource<LedgerOffsetCursor>;
}

/** The row operations one open connection offers for one ledger, its import, and the handle that closes it. */
export interface LedgerRows {
  readonly marker: ImportOnceRows<LedgerImportLine>["marker"];
  /** Claim the ledger's marker and, iff won, insert its lines and fill the companion — one transaction. */
  readonly claimImport: (request: {
    readonly source: ImportSource<LedgerImportLine>;
    readonly companion: LedgerCompanionClaim | undefined;
  }) => Promise<Result<boolean, StoreStepFailure>>;
  /** Append one line; undefined when `uniqueKey` was already taken. */
  readonly append: (request: {
    readonly stream: string;
    readonly line: Buffer;
    readonly uniqueKey: string | undefined;
  }) => Promise<Result<{ readonly seq: number } | undefined, StoreStepFailure>>;
  /** The seq of the line that took `uniqueKey`, or undefined. */
  readonly seqOfUniqueKey: (request: {
    readonly uniqueKey: string;
  }) => Promise<Result<number | undefined, StoreStepFailure>>;
  /** At most `limit` lines after `afterSeq`, oldest first; every stream when `stream` is undefined. */
  readonly readAfter: (request: {
    readonly stream: string | undefined;
    readonly afterSeq: number;
    readonly limit: number;
  }) => Promise<Result<readonly StoredLedgerLine[], StoreStepFailure>>;
  /** The newest `limit` lines, returned oldest first; every stream when `stream` is undefined. */
  readonly readTail: (request: {
    readonly stream: string | undefined;
    readonly limit: number;
  }) => Promise<Result<readonly StoredLedgerLine[], StoreStepFailure>>;
  /** At most `limit` stream names starting with `prefix`, in name order, with each one's newest line's instant. */
  readonly streams: (request: {
    readonly prefix: string;
    readonly newestFirst: boolean;
    readonly limit: number;
  }) => Promise<Result<readonly { readonly stream: string; readonly lastRecordedAt: Date }[], StoreStepFailure>>;
  /** The ledger's highest seq, 0 when it holds no line. */
  readonly maxSeq: () => Promise<Result<number, StoreStepFailure>>;
  readonly close: () => Promise<void>;
}

/** Rows per import statement: each binds six parameters, far inside the 65,535 one statement allows. */
const IMPORT_CHUNK_ROWS = 1_000;

/** The columns every line read returns. */
const RETURNED = {
  importLineNumber: ledgerLineTable.importLineNumber,
  line: ledgerLineTable.line,
  recordedAt: ledgerLineTable.recordedAt,
  seq: ledgerLineTable.seq,
  stream: ledgerLineTable.stream,
};

/**
 * One ledger's lines, optionally narrowed to one stream.
 *
 * @param ledger which ledger
 * @param stream one stream, or undefined for all
 * @returns the predicate
 */
function ledgerScope({ ledger, stream }: { ledger: LedgerId; stream: string | undefined }): SQL {
  const mine = eq(ledgerLineTable.ledger, ledger);
  return stream === undefined ? mine : and(mine, eq(ledgerLineTable.stream, stream))!;
}

/**
 * Fill the companion keyed register from the lines just imported: claim its marker and, iff won, insert each cursor
 * at the seq of the last line it had read.
 *
 * @param tx the transaction that won the ledger's marker
 * @param ledger which ledger the lines were imported into
 * @param lines the lines just imported
 * @param companion the companion register and its legacy cursors
 */
async function fillCompanion({
  tx,
  ledger,
  lines,
  companion,
}: {
  tx: StoreWriter;
  ledger: LedgerId;
  lines: readonly LedgerImportLine[];
  companion: LedgerCompanionClaim;
}): Promise<void> {
  const cursors = companion.source.state === "present" ? companion.source.records : [];
  const won = await tx
    .insert(homeFileImportTable)
    .values({ records: cursors.length, register: companion.register, sourceState: companion.source.state })
    .onConflictDoNothing({ target: homeFileImportTable.register })
    .returning({ register: homeFileImportTable.register });
  if (won.length === 0 || cursors.length === 0) {
    return;
  }
  const imported = await tx
    .select({
      lineNumber: ledgerLineTable.importLineNumber,
      relativePath: ledgerLineTable.importSource,
      seq: ledgerLineTable.seq,
    })
    .from(ledgerLineTable)
    .where(and(eq(ledgerLineTable.ledger, ledger), isNotNull(ledgerLineTable.importLineNumber)));
  const seqs = imported.map((row) => ({ lineNumber: row.lineNumber!, relativePath: row.relativePath!, seq: row.seq }));
  const rows = offsetCursorRows({ cursors, lines, seqs });
  await tx
    .insert(keyedRegisterTable)
    .values(rows.map((row) => ({ document: row.document, key: row.key, register: companion.register, revision: 1 })))
    .onConflictDoNothing();
}

/**
 * Insert the import's lines in file order, then the companion, inside the transaction that won the marker.
 *
 * @param tx the transaction that won the marker
 * @param ledger which ledger
 * @param records the lines
 * @param companion the companion to fill, if this ledger has one
 */
async function insertImported({
  tx,
  ledger,
  records,
  companion,
}: {
  tx: StoreWriter;
  ledger: LedgerId;
  records: readonly LedgerImportLine[];
  companion: LedgerCompanionClaim | undefined;
}): Promise<void> {
  const rows = records.map((record) => ({
    importLineNumber: record.lineNumber,
    importSource: record.relativePath,
    ledger,
    line: record.line,
    stream: record.stream,
    ...(record.recordedAt === undefined ? {} : { recordedAt: record.recordedAt }),
  }));
  for (let at = 0; at < rows.length; at += IMPORT_CHUNK_ROWS) {
    await tx
      .insert(ledgerLineTable)
      .values(rows.slice(at, at + IMPORT_CHUNK_ROWS))
      .onConflictDoNothing();
  }
  if (companion !== undefined) {
    await fillCompanion({ companion, ledger, lines: records, tx });
  }
}

/**
 * The stream listing over one open client: names in byte order, each with its newest line's instant.
 *
 * @param client the open store connection
 * @param ledger the ledger id the listing is scoped to
 * @returns `streams`
 */
function streamsStatement({ client, ledger }: { client: StoreClient; ledger: LedgerId }): LedgerRows["streams"] {
  const table = ledgerLineTable;
  const streamBytes = sql`${table.stream} collate "C"`;
  return ({ prefix, newestFirst, limit }) =>
    storeStep({
      doing: `list the ${ledger} ledger's streams`,
      statement: async () =>
        (
          await client.db
            .select({ lastRecordedAt: max(table.recordedAt), stream: table.stream })
            .from(table)
            .where(and(eq(table.ledger, ledger), sql`starts_with(${table.stream}, ${prefix})`))
            .groupBy(table.stream)
            .orderBy(newestFirst ? desc(streamBytes) : asc(streamBytes))
            .limit(limit)
        ).map((row) => ({ lastRecordedAt: row.lastRecordedAt!, stream: row.stream })),
    });
}

/**
 * The line reads over one open client.
 *
 * @param client the open store connection
 * @param ledger the ledger id every read is scoped to
 * @returns `readAfter`, `readTail` and `maxSeq`
 */
function readStatements({
  client,
  ledger,
}: {
  client: StoreClient;
  ledger: LedgerId;
}): Pick<LedgerRows, "maxSeq" | "readAfter" | "readTail"> {
  const table = ledgerLineTable;
  return {
    maxSeq: () =>
      storeStep({
        doing: `read the ${ledger} ledger's newest position`,
        statement: async () =>
          (
            await client.db
              .select({ top: sql<number>`coalesce(max(${table.seq}), 0)`.mapWith(Number) })
              .from(table)
              .where(eq(table.ledger, ledger))
          )[0]!.top,
      }),
    readAfter: ({ stream, afterSeq, limit }) =>
      storeStep({
        doing: `read the ${ledger} ledger`,
        statement: () =>
          client.db
            .select(RETURNED)
            .from(table)
            .where(and(ledgerScope({ ledger, stream }), gt(table.seq, afterSeq)))
            .orderBy(asc(table.seq))
            .limit(limit),
      }),
    readTail: ({ stream, limit }) =>
      storeStep({
        doing: `read the ${ledger} ledger's newest lines`,
        statement: async () =>
          (
            await client.db
              .select(RETURNED)
              .from(table)
              .where(ledgerScope({ ledger, stream }))
              .orderBy(desc(table.seq))
              .limit(limit)
          ).toReversed(),
      }),
  };
}

/**
 * The row operations over one open client, addressing one ledger's lines.
 *
 * @param client the open store connection
 * @param ledger the ledger id every statement and the import marker are scoped to
 * @returns the operations, and the close the caller owns
 */
export function ledgerRowsOver({ client, ledger }: { client: StoreClient; ledger: LedgerId }): LedgerRows {
  const table = ledgerLineTable;
  const scoped = ({ companion }: { companion: LedgerCompanionClaim | undefined }): ImportOnceRows<LedgerImportLine> =>
    importOnceScopedRowsOver<LedgerImportLine>({
      client,
      insertRecords: ({ tx, records }) => insertImported({ companion, ledger, records, tx }),
      register: ledger,
      rowsDeletable: false,
      scope: eq(table.ledger, ledger),
      table,
    });
  return {
    ...readStatements({ client, ledger }),
    streams: streamsStatement({ client, ledger }),
    append: ({ stream, line, uniqueKey }) =>
      storeStep({
        doing: `append to the ${ledger} ledger`,
        statement: async () =>
          (
            await client.db
              .insert(table)
              .values({ ledger, line, stream, ...(uniqueKey === undefined ? {} : { uniqueKey }) })
              .onConflictDoNothing()
              .returning({ seq: table.seq })
          )[0],
      }),
    claimImport: ({ source, companion }) => scoped({ companion }).claim({ source }),
    close: () => client.close(),
    marker: () => scoped({ companion: undefined }).marker(),
    seqOfUniqueKey: ({ uniqueKey }) =>
      storeStep({
        doing: `read the ${ledger} ledger's line for ${uniqueKey}`,
        statement: async () =>
          (
            await client.db
              .select({ seq: table.seq })
              .from(table)
              .where(and(eq(table.ledger, ledger), eq(table.uniqueKey, uniqueKey)))
              .limit(1)
          )[0]?.seq,
      }),
  };
}
