/**
 * An in-memory per-key register for unit tests: the REAL orchestration (`src/store/keyedRegister.ts` — the one-time
 * import, insert-if-absent, compare-and-set, compare-and-delete, the refusals) over a `Map` standing in for the
 * register's `keyed_register` rows, with the same statement semantics Postgres gives them. A plain fake, not a mock
 * (`.claude/rules/testing.md`): nothing is stubbed out of a module; a plain object of functions is passed where the
 * production one would be.
 *
 * A domain's test hands it the domain's REAL `readImport` and decoder, so a test that seeds the old directory under its
 * throwaway home sees exactly what an install with an empty store sees: the directory imported once, then never read.
 * One fake is one register in one store; the `home` an operation names selects the directory `readImport` reads and
 * nothing else. What only Postgres decides — the CHECKs, the partial indexes, a real race — is the opt-in integration
 * proof (`src/__tests__/integration/keyedRegisterStore.test.ts`).
 */
import { err, ok, type Result } from "../lib/result.js";
import {
  type KeyedDocumentField,
  type KeyedImportRecord,
  type KeyedRegisterOperations,
  type KeyedRegisterRows,
  type KeyedRegisterSeams,
  keyedRegister,
  type StoredKeyedRow,
} from "../store/keyedRegister.js";

/** The in-memory rows of one register, its import marker, and counts a test can assert on. */
export interface MemoryKeyedStore {
  readonly rows: Map<string, StoredKeyedRow>;
  /** The register's `home_file_import` marker, once an import (or a ledger's companion) claimed it. */
  marker: { readonly records: number } | undefined;
  /** Connections opened, so a test can see an operation never reached the store. */
  opened: number;
  /** Write statements run, so a test can see a refused write was not retried. */
  writes: number;
}

/** The reason every fake outage carries, so a test can assert it reached the message. */
export const KEYED_FAKE_OUTAGE_REASON = "connect ECONNREFUSED 127.0.0.1:54322 (a keyed-register fake outage)";

/** What `failNext` can make the next operation meet. */
type KeyedFakeFailure = "revisionConflict" | "storeUnavailable";

/** The fake: the register's real operations, the store under them, and the one-shot failure seam. */
export interface InMemoryKeyedRegister<Document, Failure> extends KeyedRegisterOperations<Document, Failure> {
  readonly store: MemoryKeyedStore;
  /**
   * Make the NEXT operation meet a failure: `storeUnavailable` refuses its connection; `revisionConflict` makes its
   * write statement miss, as if another writer had moved the row between the caller's read and its write.
   */
  readonly failNext: (request: { readonly code: KeyedFakeFailure }) => void;
}

/**
 * A fresh, empty store.
 *
 * @returns no rows and no marker
 */
export function memoryKeyedStore(): MemoryKeyedStore {
  return { marker: undefined, opened: 0, rows: new Map(), writes: 0 };
}

/**
 * Byte order, as `collate "C"` orders keys.
 *
 * @param left one key
 * @param right another
 * @returns negative, zero or positive
 */
export function byteOrder({ left, right }: { left: string; right: string }): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

/**
 * The instant an imported row is stamped with: the old file's own, when the domain kept it — as the import's insert
 * writes it — and the clock's otherwise, as the column default would.
 *
 * @param given the file's instant, when the domain read one
 * @param now the clock
 * @returns the instant
 */
export function importedAt({ given, now }: { given: Date | undefined; now: () => Date }): Date {
  if (given !== undefined) {
    return given;
  }
  return now();
}

/**
 * A document field as Postgres's `->>` reads it: a string as itself, another scalar as its JSON text, absent or JSON
 * null as SQL null.
 *
 * @param document the stored document
 * @param field the field read
 * @returns the text, or null
 */
function fieldText({ document, field }: { document: unknown; field: KeyedDocumentField }): string | null {
  if (typeof document !== "object" || document === null || !(field in document)) {
    return null;
  }
  const value: unknown = Reflect.get(document, field);
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * The import marker's two operations over the store.
 *
 * @param store the in-memory store
 * @param now the clock an imported row without its own instant is stamped with
 * @returns `marker` and `claim`
 */
function memoryMarker({
  store,
  now,
}: {
  store: MemoryKeyedStore;
  now: () => Date;
}): Pick<KeyedRegisterRows, "claim" | "marker"> {
  return {
    claim: ({ source }) => {
      if (store.marker !== undefined) {
        return Promise.resolve(ok(false));
      }
      const records: readonly KeyedImportRecord[] = source.state === "present" ? source.records : [];
      store.marker = { records: records.length };
      for (const record of records) {
        const at = importedAt({ given: record.updatedAt, now });
        if (!store.rows.has(record.key)) {
          store.rows.set(record.key, {
            createdAt: at,
            document: structuredClone(record.value),
            key: record.key,
            revision: 1,
            updatedAt: at,
          });
        }
      }
      return Promise.resolve(ok(true));
    },
    marker: () =>
      Promise.resolve(
        ok(
          store.marker === undefined
            ? undefined
            : { records: store.marker.records, rowsDeletable: true, tableHasRows: false },
        ),
      ),
  };
}

/**
 * The move statement over the store: one synchronous step, so — like the real store's one transaction — nothing
 * interleaves between the compare-and-delete and the insert, and a move that finds every key taken changes nothing.
 *
 * @param store the in-memory store
 * @param now the clock the moved row is stamped with
 * @param misses counts the write, and answers whether the pending miss lands on it
 * @returns `move`
 */
function memoryMove({
  store,
  now,
  misses,
}: {
  store: MemoryKeyedStore;
  now: () => Date;
  misses: () => boolean;
}): KeyedRegisterRows["move"] {
  return ({ fromKey, expectedRevision, toKeys }) => {
    const moving = store.rows.get(fromKey);
    if (misses() || moving?.revision !== expectedRevision) {
      return Promise.resolve(ok({ kind: "conflict" as const }));
    }
    const toKey = toKeys.find((key) => !store.rows.has(key));
    if (toKey === undefined) {
      return Promise.resolve(ok({ kind: "taken" as const }));
    }
    store.rows.delete(fromKey);
    store.rows.set(toKey, { ...moving, key: toKey, revision: 1, updatedAt: now() });
    return Promise.resolve(ok({ kind: "moved" as const, toKey }));
  };
}

/**
 * The row statements over the store, with Postgres's semantics: byte-ordered keys, insert-if-absent, and a
 * compare-and-set or compare-and-delete that names the revision it replaces.
 *
 * @param store the in-memory store
 * @param now the clock a written row is stamped with
 * @param missNext whether the next write misses, consumed by that write
 * @returns the statements
 */
function memoryKeyedRows({
  store,
  now,
  missNext,
}: {
  store: MemoryKeyedStore;
  now: () => Date;
  missNext: { pending: boolean };
}): KeyedRegisterRows {
  const misses = (): boolean => {
    store.writes += 1;
    const missed = missNext.pending;
    missNext.pending = false;
    return missed;
  };
  const sorted = (): StoredKeyedRow[] =>
    [...store.rows.values()].toSorted((a, b) => byteOrder({ left: a.key, right: b.key }));
  return {
    ...memoryMarker({ now, store }),
    close: () => Promise.resolve(),
    findByDocumentField: ({ field, value }) =>
      Promise.resolve(ok(sorted().filter((row) => fieldText({ document: row.document, field }) === value))),
    get: ({ key }) => Promise.resolve(ok(store.rows.get(key))),
    insert: ({ key, document }) => {
      if (misses() || store.rows.has(key)) {
        return Promise.resolve(ok(undefined));
      }
      const row = { createdAt: now(), document: structuredClone(document), key, revision: 1, updatedAt: now() };
      store.rows.set(key, row);
      return Promise.resolve(ok(row));
    },
    list: ({ keyPrefix, afterKey, limit }) =>
      Promise.resolve(
        ok(
          sorted()
            .filter((row) => keyPrefix === undefined || row.key.startsWith(keyPrefix))
            .filter((row) => afterKey === undefined || byteOrder({ left: row.key, right: afterKey }) > 0)
            .slice(0, limit),
        ),
      ),
    move: memoryMove({ misses, now, store }),
    remove: ({ key, expectedRevision }) => {
      if (misses() || store.rows.get(key)?.revision !== expectedRevision) {
        return Promise.resolve(ok(false));
      }
      store.rows.delete(key);
      return Promise.resolve(ok(true));
    },
    update: ({ key, document, expectedRevision }) => {
      const current = store.rows.get(key);
      if (misses() || current?.revision !== expectedRevision) {
        return Promise.resolve(ok(undefined));
      }
      const row = { ...current, document: structuredClone(document), revision: expectedRevision + 1, updatedAt: now() };
      store.rows.set(key, row);
      return Promise.resolve(ok(row));
    },
  };
}

/**
 * One register over an in-memory store, running the real orchestration.
 *
 * @param errors the domain's real failure factories
 * @param decodeStored the domain's real decoder
 * @param readImport the domain's real read of its old directory
 * @param seed rows the store holds before any operation, each at revision 1 (the import marker is NOT claimed)
 * @param now the clock every written row is stamped with
 * @param store the store to run over, when a test shares one (a ledger's companion fills it); a fresh one otherwise
 * @returns the register, its store, and the failure seam
 */
export function inMemoryKeyedRegister<Document, Failure>({
  errors,
  decodeStored,
  readImport,
  seed,
  now,
  store = memoryKeyedStore(),
}: {
  errors: KeyedRegisterSeams<Document, Failure>["errors"];
  decodeStored: KeyedRegisterSeams<Document, Failure>["decodeStored"];
  readImport: KeyedRegisterSeams<Document, Failure>["readImport"];
  seed: readonly { readonly key: string; readonly document: unknown }[];
  now: () => Date;
  store?: MemoryKeyedStore;
}): InMemoryKeyedRegister<Document, Failure> {
  for (const { key, document } of seed) {
    store.rows.set(key, { createdAt: now(), document: structuredClone(document), key, revision: 1, updatedAt: now() });
  }
  const missNext = { pending: false };
  let outageNext = false;
  const connect = (): Promise<Result<KeyedRegisterRows, Failure>> => {
    if (outageNext) {
      outageNext = false;
      return Promise.resolve(err(errors.storeUnavailable({ doing: "be opened", reason: KEYED_FAKE_OUTAGE_REASON })));
    }
    store.opened += 1;
    return Promise.resolve(ok(memoryKeyedRows({ missNext, now, store })));
  };
  return {
    ...keyedRegister({ seams: { connect, decodeStored, errors, readImport } }),
    failNext: ({ code }) => {
      if (code === "storeUnavailable") {
        outageNext = true;
        return;
      }
      missNext.pending = true;
    },
    store,
  };
}
