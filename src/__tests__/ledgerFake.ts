/**
 * An in-memory ledger for unit tests: the REAL orchestration (`src/store/ledgerRegister.ts` — the one-time import of
 * the old files as raw lines, the at-most-once append, the refusals) over an array standing in for the ledger's
 * `ledger_line` rows, with the statement semantics Postgres gives them. A plain fake, not a mock
 * (`.claude/rules/testing.md`).
 *
 * A domain's test hands it the domain's REAL `importFiles`, so a test that seeds the old JSONL under its throwaway
 * home sees exactly what an install with an empty store sees: the files imported once, line for line, then never
 * read. One fake is one ledger in one store. A ledger with a companion keyed register (byte-offset cursors) fills the
 * {@link MemoryKeyedStore} it is handed, so the companion's own fake can read what the import wrote. What only
 * Postgres decides is the opt-in integration proof (`src/__tests__/integration/ledgerLineStore.test.ts`).
 */
import { err, ok, type Result } from "../lib/result.js";
import { offsetCursorRows } from "../store/ledgerImport.js";
import {
  type LedgerCompanionClaim,
  type LedgerImportCompanion,
  type LedgerImportLine,
  type LedgerOperations,
  type LedgerRows,
  type LedgerSeams,
  ledgerRegister,
  type StoredLedgerLine,
} from "../store/ledgerRegister.js";
import { byteOrder, importedAt, type MemoryKeyedStore } from "./keyedRegisterFake.js";

/** One stored line, with the two columns a reader never sees but the store keeps. */
interface MemoryLedgerLine extends StoredLedgerLine {
  /** The at-most-once key the line took; undefined where the column is null. */
  readonly uniqueKey: string | undefined;
  readonly importSource: string | null;
}

/** The in-memory lines of one ledger, its import marker, and counts a test can assert on. */
interface MemoryLedgerStore {
  readonly lines: MemoryLedgerLine[];
  marker: { readonly records: number } | undefined;
  /** The next seq handed out; shared ledgers in Postgres share one identity, one fake needs only its own. */
  nextSeq: number;
  /** Connections opened, so a test can see an operation never reached the store. */
  opened: number;
}

/** The reason every fake outage carries, so a test can assert it reached the message. */
export const LEDGER_FAKE_OUTAGE_REASON = "connect ECONNREFUSED 127.0.0.1:54322 (a ledger fake outage)";

/** The fake: the ledger's real operations, the store under them, and the one-shot outage seam. */
export interface InMemoryLedger<Failure> extends LedgerOperations<Failure> {
  readonly store: MemoryLedgerStore;
  /** Make the NEXT operation's connection refuse, as a store outage. */
  readonly failNext: (request: { readonly code: "storeUnavailable" }) => void;
}

/**
 * Append one line to the store, as an insert hands out the next seq.
 *
 * @param store the in-memory store
 * @param line the line, with its stream and the columns a reader never sees
 * @returns the stored line
 */
function push({ store, line }: { store: MemoryLedgerStore; line: Omit<MemoryLedgerLine, "seq"> }): MemoryLedgerLine {
  const stored = { ...line, seq: store.nextSeq };
  store.nextSeq += 1;
  store.lines.push(stored);
  return stored;
}

/**
 * Claim the ledger's marker and, iff won, insert the imported lines and fill the companion — as the transaction does.
 *
 * @param store the ledger's store
 * @param source the imported lines
 * @param companion the companion claim, with the keyed store it fills
 * @param now the clock a line without its own instant is stamped with
 * @returns whether this claim won the marker
 */
function claimImport({
  store,
  source,
  companion,
  now,
}: {
  store: MemoryLedgerStore;
  source: Parameters<LedgerRows["claimImport"]>[0]["source"];
  companion: (LedgerCompanionClaim & { readonly into: MemoryKeyedStore }) | undefined;
  now: () => Date;
}): boolean {
  if (store.marker !== undefined) {
    return false;
  }
  const lines: readonly LedgerImportLine[] = source.state === "present" ? source.records : [];
  store.marker = { records: lines.length };
  const seqs = lines.map((line) => {
    const stored = push({
      line: {
        importLineNumber: line.lineNumber,
        importSource: line.relativePath,
        line: Buffer.from(line.line),
        recordedAt: importedAt({ given: line.recordedAt, now }),
        stream: line.stream,
        uniqueKey: undefined,
      },
      store,
    });
    return { lineNumber: line.lineNumber, relativePath: line.relativePath, seq: stored.seq };
  });
  if (companion === undefined || companion.into.marker !== undefined) {
    return true;
  }
  const cursors = companion.source.state === "present" ? companion.source.records : [];
  companion.into.marker = { records: cursors.length };
  for (const row of offsetCursorRows({ cursors, lines, seqs })) {
    const at = now();
    companion.into.rows.set(row.key, {
      createdAt: at,
      document: row.document,
      key: row.key,
      revision: 1,
      updatedAt: at,
    });
  }
  return true;
}

/**
 * The read statements over the store, with Postgres's semantics.
 *
 * @param store the in-memory store
 * @returns `readAfter`, `readTail`, `streams` and `maxSeq`
 */
function memoryReads({
  store,
}: {
  store: MemoryLedgerStore;
}): Pick<LedgerRows, "maxSeq" | "readAfter" | "readTail" | "streams"> {
  const inStream = ({ stream }: { stream: string | undefined }): MemoryLedgerLine[] =>
    store.lines.filter((line) => stream === undefined || line.stream === stream);
  return {
    maxSeq: () => Promise.resolve(ok(Math.max(0, ...store.lines.map((line) => line.seq)))),
    readAfter: ({ stream, afterSeq, limit }) =>
      Promise.resolve(
        ok(
          inStream({ stream })
            .filter((line) => line.seq > afterSeq)
            .slice(0, limit),
        ),
      ),
    readTail: ({ stream, limit }) => {
      const lines = inStream({ stream });
      return Promise.resolve(ok(lines.slice(Math.max(0, lines.length - limit))));
    },
    streams: ({ prefix, newestFirst, limit }) => {
      const last = new Map<string, Date>();
      for (const line of store.lines.filter((each) => each.stream.startsWith(prefix))) {
        const seen = last.get(line.stream);
        if (seen === undefined || line.recordedAt > seen) {
          last.set(line.stream, line.recordedAt);
        }
      }
      const named = [...last.entries()]
        .map(([stream, lastRecordedAt]) => ({ lastRecordedAt, stream }))
        .toSorted((a, b) => byteOrder({ left: a.stream, right: b.stream }));
      return Promise.resolve(ok((newestFirst ? named.toReversed() : named).slice(0, limit)));
    },
  };
}

/**
 * The write and import statements over the store, with Postgres's semantics: a unique key appended twice is the
 * no-op the `on conflict do nothing` insert is.
 *
 * @param store the in-memory store
 * @param now the clock every line is stamped with
 * @param companion the companion keyed register the import fills, with the store it fills
 * @returns `append`, `claimImport`, `close`, `marker` and `seqOfUniqueKey`
 */
function memoryWrites<Failure>({
  store,
  now,
  companion,
}: {
  store: MemoryLedgerStore;
  now: () => Date;
  companion: (LedgerImportCompanion<Failure> & { readonly into: MemoryKeyedStore }) | undefined;
}): Pick<LedgerRows, "append" | "claimImport" | "close" | "marker" | "seqOfUniqueKey"> {
  return {
    append: ({ stream, line, uniqueKey }) => {
      if (uniqueKey !== undefined && store.lines.some((each) => each.uniqueKey === uniqueKey)) {
        return Promise.resolve(ok(undefined));
      }
      const stored = push({
        line: { importLineNumber: null, importSource: null, line, recordedAt: now(), stream, uniqueKey },
        store,
      });
      return Promise.resolve(ok({ seq: stored.seq }));
    },
    claimImport: ({ source, companion: claim }) =>
      Promise.resolve(
        ok(
          claimImport({
            companion: claim === undefined || companion === undefined ? undefined : { ...claim, into: companion.into },
            now,
            source,
            store,
          }),
        ),
      ),
    close: () => Promise.resolve(),
    marker: () =>
      Promise.resolve(
        ok(
          store.marker === undefined
            ? undefined
            : { records: store.marker.records, tableHasRows: store.lines.length > 0 },
        ),
      ),
    seqOfUniqueKey: ({ uniqueKey }) =>
      Promise.resolve(ok(store.lines.find((line) => line.uniqueKey === uniqueKey)?.seq)),
  };
}

/**
 * One ledger over an in-memory store, running the real orchestration.
 *
 * @param errors the domain's real failure factories
 * @param importFiles the domain's real listing of its old files
 * @param seed lines the store holds before any operation, appended in order (the import marker is NOT claimed)
 * @param now the clock every line is stamped with
 * @param companion the companion keyed register this ledger's import fills, with the store it fills
 * @returns the ledger, its store, and the outage seam
 */
export function inMemoryLedger<Failure>({
  errors,
  importFiles,
  seed,
  now,
  companion,
}: {
  errors: LedgerSeams<Failure>["errors"];
  importFiles: LedgerSeams<Failure>["importFiles"];
  seed: readonly { readonly stream: string; readonly line: string }[];
  now: () => Date;
  companion?: LedgerImportCompanion<Failure> & { readonly into: MemoryKeyedStore };
}): InMemoryLedger<Failure> {
  const store: MemoryLedgerStore = { lines: [], marker: undefined, nextSeq: 1, opened: 0 };
  for (const { stream, line } of seed) {
    const bytes = Buffer.from(line, "utf8");
    push({
      line: {
        importLineNumber: null,
        importSource: null,
        line: bytes,
        recordedAt: now(),
        stream,
        uniqueKey: undefined,
      },
      store,
    });
  }
  let outageNext = false;
  const rows: LedgerRows = { ...memoryReads({ store }), ...memoryWrites({ companion, now, store }) };
  const connect = (): Promise<Result<LedgerRows, Failure>> => {
    if (outageNext) {
      outageNext = false;
      return Promise.resolve(err(errors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON })));
    }
    store.opened += 1;
    return Promise.resolve(ok(rows));
  };
  const seams: LedgerSeams<Failure> = {
    connect,
    errors,
    importFiles,
    ...(companion === undefined ? {} : { companion }),
  };
  return {
    ...ledgerRegister({ seams }),
    failNext: () => {
      outageNext = true;
    },
    store,
  };
}
