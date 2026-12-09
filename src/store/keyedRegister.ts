/**
 * One per-key register as store rows — `keyed_register` (`./schema/keyedRegister.ts`) — read, imported ONCE from the
 * directory of files it used to be, and changed only by insert-if-absent, compare-and-set and compare-and-delete.
 * `./singletonRegister.ts`'s shape, widened from one document to one document per key.
 *
 * Each domain keeps its own port, its own document decoder and its own error union: this module is generic plumbing
 * and owns NO failure type. Every failure it reports is built by the factories the domain hands it
 * ({@link KeyedRegisterErrorFactories}), so a Gmail refusal is a Gmail error and a recipe refusal a recipe one
 * (`.claude/rules/error-handling.md`: no shared base type across domains).
 *
 * ## The one-time import, before every operation
 *
 * Every operation opens one connection and first makes sure the register's old directory was imported
 * (`./registerImport.ts`'s protocol over this register's own `home_file_import` marker): with no marker the domain's
 * `readImport` is consulted, the marker and every record commit in ONE transaction, and only the transaction that won
 * the marker inserts. A write made before any read therefore never strands the directory behind a non-empty register.
 * With a marker, the directory is never opened again. Rows here are deleted in the ordinary course (a released claim,
 * a cleared debt), so an emptied register is no evidence of a lost import and the marker is trusted on presence alone.
 *
 * A record the domain decoder would reject is imported AS-IS and surfaces later as that one key's decode failure,
 * exactly as one corrupt file surfaced for its own key: one rotten file neither blocks the register nor vanishes.
 *
 * ## Writes are never retried
 *
 * `insertIfAbsent` that finds the key taken is the domain's `alreadyExists`; a compare-and-set or compare-and-delete
 * that finds the row moved (or gone) is its `revisionConflict`. Nothing replays either: re-judging against a register
 * that moved is the caller's.
 *
 * ## A store outage is a refusal, never the directory
 *
 * No selection, an unreachable database, a failed statement, a seam that rejected: every one is the domain's
 * `storeUnavailable`. NONE reads the old files — a directory that stopped being the authority is exactly how a
 * register becomes confidently wrong.
 */
import { err, ok, type Result } from "#lib/result.js";

import { connectStore } from "./client.js";
import {
  type KeyedDocumentField,
  type KeyedImportRecord,
  type KeyedRegisterRows,
  keyedRegisterRowsOver,
  type StoredKeyedRow,
} from "./keyedRegisterRows.js";
import { ensureImported, type ImportSource, overConnection, type StoreStepFailure } from "./registerImport.js";
import type { KeyedRegisterId } from "./schema/keyedRegister.js";

export type { KeyedDocumentField, KeyedImportRecord, KeyedRegisterRows, StoredKeyedRow } from "./keyedRegisterRows.js";

/** One row, decoded into the domain's document, with its revision and timestamps. */
export interface StoredKeyedDocument<Document> {
  readonly key: string;
  readonly document: Document;
  readonly revision: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** The failures this module reports, built by the domain so the error stays the domain's. */
export interface KeyedRegisterErrorFactories<Failure> {
  /** The store could not be selected, reached or queried; `doing` finishes "the store could not …". */
  readonly storeUnavailable: (request: { readonly doing: string; readonly reason: string }) => Failure;
  /** Another writer moved or removed the row first. */
  readonly revisionConflict: (request: { readonly key: string; readonly expectedRevision: number }) => Failure;
  /** An insert-if-absent found the key already taken. */
  readonly alreadyExists: (request: { readonly key: string }) => Failure;
  /** A request this register can never hold — an empty key. A domain's own decode failure is its `decodeStored`'s. */
  readonly invalid: (request: { readonly key: string; readonly detail: string }) => Failure;
  /** The old directory, or one file in it, would not read or parse; built by the domain's `readImport`. */
  readonly importUnreadable: (request: { readonly source: string; readonly detail: string }) => Failure;
}

/** Every effect one register performs, injected so the orchestration is testable without a database. */
export interface KeyedRegisterSeams<Document, Failure> {
  /** Open the store for one home, as this register's rows. */
  readonly connect: (request: { readonly home: string }) => Promise<Result<KeyedRegisterRows, Failure>>;
  /**
   * The old directory's records: absent, every record keyed with its PARSED JSON value, or the problem. Consulted
   * only with no marker. A file that is not JSON refuses the whole import (`importUnreadable`, naming the file); a
   * JSON value the decoder would reject imports as-is.
   */
  readonly readImport: (request: { readonly home: string }) => Result<ImportSource<KeyedImportRecord>, Failure>;
  /** Decode one stored `jsonb` document under its key. */
  readonly decodeStored: (request: { readonly key: string; readonly value: unknown }) => Result<Document, Failure>;
  readonly errors: KeyedRegisterErrorFactories<Failure>;
}

/** One register's operations, as one value a domain port is written over. */
export interface KeyedRegisterOperations<Document, Failure> {
  readonly get: (request: {
    readonly home: string;
    readonly key: string;
  }) => Promise<Result<StoredKeyedDocument<Document> | undefined, Failure>>;
  /** Ordered by key (byte order); each row decoded on its own so a domain can report a bad row beside good ones. */
  readonly list: (request: {
    readonly home: string;
    readonly keyPrefix: string | undefined;
    readonly afterKey: string | undefined;
    readonly limit: number;
  }) => Promise<
    Result<
      readonly { readonly key: string; readonly decoded: Result<StoredKeyedDocument<Document>, Failure> }[],
      Failure
    >
  >;
  /** Create the row at revision 1; a key already taken is `alreadyExists`. */
  readonly insertIfAbsent: (request: {
    readonly home: string;
    readonly key: string;
    readonly document: Document;
  }) => Promise<Result<StoredKeyedDocument<Document>, Failure>>;
  /** Replace the row iff it is still at `expectedRevision`; otherwise `revisionConflict`. */
  readonly compareAndSet: (request: {
    readonly home: string;
    readonly key: string;
    readonly document: Document;
    readonly expectedRevision: number;
  }) => Promise<Result<StoredKeyedDocument<Document>, Failure>>;
  /** Delete the row iff it is still at `expectedRevision`; otherwise (moved, or gone) `revisionConflict`. */
  readonly compareAndDelete: (request: {
    readonly home: string;
    readonly key: string;
    readonly expectedRevision: number;
  }) => Promise<Result<void, Failure>>;
  /** Only the two indexed lookups: a worker session by id, the one open propagation batch (`value: null`). */
  readonly findByDocumentField: (request: {
    readonly home: string;
    readonly field: KeyedDocumentField;
    readonly value: string | null;
  }) => Promise<Result<readonly StoredKeyedDocument<Document>[], Failure>>;
  /**
   * In one transaction, move the row iff it is still at `expectedRevision` to the first free of `toKeys`, answering
   * that key; a moved or missing row is `revisionConflict`, every key taken is `alreadyExists` — and in both the row
   * stands exactly where it was.
   */
  readonly compareAndMove: (request: {
    readonly home: string;
    readonly fromKey: string;
    readonly expectedRevision: number;
    readonly toKeys: readonly string[];
  }) => Promise<Result<string, Failure>>;
}

/** Decode one stored row into the domain's document, keeping its revision and timestamps. */
function decodedOf<Document, Failure>({
  row,
  seams,
}: {
  row: StoredKeyedRow;
  seams: KeyedRegisterSeams<Document, Failure>;
}): Result<StoredKeyedDocument<Document>, Failure> {
  return seams.decodeStored({ key: row.key, value: row.document }).map((document) => ({
    createdAt: row.createdAt,
    document,
    key: row.key,
    revision: row.revision,
    updatedAt: row.updatedAt,
  }));
}

/** Decode every row, refusing with the first one that will not decode. */
function allDecoded<Document, Failure>({
  rows,
  seams,
}: {
  rows: readonly StoredKeyedRow[];
  seams: KeyedRegisterSeams<Document, Failure>;
}): Result<readonly StoredKeyedDocument<Document>[], Failure> {
  const documents: StoredKeyedDocument<Document>[] = [];
  for (const row of rows) {
    const decoded = decodedOf({ row, seams });
    if (decoded.isErr()) {
      return err(decoded.error);
    }
    documents.push(decoded.value);
  }
  return ok(documents);
}

/**
 * Run one operation: open a connection, make sure the old directory was imported, run the body, always close.
 *
 * @param seams the register's effects
 * @param home the home whose store is opened and whose directory is imported
 * @param key the key the operation addresses, refused when empty; undefined for an operation over many keys
 * @param body the operation, over the open rows, naming a failed step the domain's way
 * @returns the body's answer, or the refusal
 */
async function overImportedRows<Document, Failure, Answer>({
  seams,
  home,
  key,
  body,
}: {
  seams: KeyedRegisterSeams<Document, Failure>;
  home: string;
  key: string | undefined;
  body: (request: {
    readonly rows: KeyedRegisterRows;
    readonly unavailable: (failure: StoreStepFailure) => Failure;
  }) => Promise<Result<Answer, Failure>>;
}): Promise<Result<Answer, Failure>> {
  if (key === "") {
    return err(seams.errors.invalid({ detail: "a register key is never empty", key }));
  }
  const unavailable = (failure: StoreStepFailure): Failure =>
    seams.errors.storeUnavailable({ doing: failure.doing, reason: failure.reason });
  return overConnection({
    body: async (rows: KeyedRegisterRows) => {
      const imported = await ensureImported({ readSource: () => seams.readImport({ home }), rows, unavailable });
      if (imported.isErr()) {
        return err(imported.error);
      }
      return body({ rows, unavailable });
    },
    connect: () => seams.connect({ home }),
    unavailable,
  });
}

/**
 * The three reads over the open rows.
 *
 * @param seams the register's effects
 * @returns `get`, `list` and `findByDocumentField`
 */
function readOperations<Document, Failure>({
  seams,
}: {
  seams: KeyedRegisterSeams<Document, Failure>;
}): Pick<KeyedRegisterOperations<Document, Failure>, "findByDocumentField" | "get" | "list"> {
  return {
    findByDocumentField: ({ home, field, value }) =>
      overImportedRows({
        body: async ({ rows, unavailable }) => {
          const found = await rows.findByDocumentField({ field, value });
          if (found.isErr()) {
            return err(unavailable(found.error));
          }
          return allDecoded({ rows: found.value, seams });
        },
        home,
        key: undefined,
        seams,
      }),
    get: ({ home, key }) =>
      overImportedRows({
        body: async ({ rows, unavailable }) => {
          const found = await rows.get({ key });
          if (found.isErr()) {
            return err(unavailable(found.error));
          }
          return found.value === undefined ? ok(undefined) : decodedOf({ row: found.value, seams });
        },
        home,
        key,
        seams,
      }),
    list: ({ home, keyPrefix, afterKey, limit }) =>
      overImportedRows({
        body: async ({ rows, unavailable }) => {
          const page = await rows.list({ afterKey, keyPrefix, limit });
          if (page.isErr()) {
            return err(unavailable(page.error));
          }
          return ok(page.value.map((row) => ({ decoded: decodedOf({ row, seams }), key: row.key })));
        },
        home,
        key: undefined,
        seams,
      }),
  };
}

/**
 * The three writes over the open rows, each one statement and never retried.
 *
 * @param seams the register's effects
 * @returns `insertIfAbsent`, `compareAndSet` and `compareAndDelete`
 */
function writeOperations<Document, Failure>({
  seams,
}: {
  seams: KeyedRegisterSeams<Document, Failure>;
}): Pick<KeyedRegisterOperations<Document, Failure>, "compareAndDelete" | "compareAndSet" | "insertIfAbsent"> {
  return {
    compareAndDelete: ({ home, key, expectedRevision }) =>
      overImportedRows({
        body: async ({ rows, unavailable }) => {
          const removed = await rows.remove({ expectedRevision, key });
          if (removed.isErr()) {
            return err(unavailable(removed.error));
          }
          return removed.value ? ok(undefined) : err(seams.errors.revisionConflict({ expectedRevision, key }));
        },
        home,
        key,
        seams,
      }),
    compareAndSet: ({ home, key, document, expectedRevision }) =>
      overImportedRows({
        body: async ({ rows, unavailable }) => {
          const written = await rows.update({ document, expectedRevision, key });
          if (written.isErr()) {
            return err(unavailable(written.error));
          }
          if (written.value === undefined) {
            return err(seams.errors.revisionConflict({ expectedRevision, key }));
          }
          return decodedOf({ row: written.value, seams });
        },
        home,
        key,
        seams,
      }),
    insertIfAbsent: ({ home, key, document }) =>
      overImportedRows({
        body: async ({ rows, unavailable }) => {
          const written = await rows.insert({ document, key });
          if (written.isErr()) {
            return err(unavailable(written.error));
          }
          if (written.value === undefined) {
            return err(seams.errors.alreadyExists({ key }));
          }
          return decodedOf({ row: written.value, seams });
        },
        home,
        key,
        seams,
      }),
  };
}

/**
 * The one move over the open rows: a compare-and-delete and an insert committed together, never retried.
 *
 * @param seams the register's effects
 * @returns `compareAndMove`
 */
function moveOperation<Document, Failure>({
  seams,
}: {
  seams: KeyedRegisterSeams<Document, Failure>;
}): Pick<KeyedRegisterOperations<Document, Failure>, "compareAndMove"> {
  return {
    compareAndMove: ({ home, fromKey, expectedRevision, toKeys }) =>
      overImportedRows({
        body: async ({ rows, unavailable }) => {
          const moved = await rows.move({ expectedRevision, fromKey, toKeys });
          if (moved.isErr()) {
            return err(unavailable(moved.error));
          }
          if (moved.value.kind === "conflict") {
            return err(seams.errors.revisionConflict({ expectedRevision, key: fromKey }));
          }
          if (moved.value.kind === "taken") {
            return err(seams.errors.alreadyExists({ key: toKeys.join(", ") }));
          }
          return ok(moved.value.toKey);
        },
        home,
        key: fromKey,
        seams,
      }),
  };
}

/**
 * One per-key register whose authority is its store rows, over whichever seams it is handed.
 *
 * @param seams the effects — production's come from {@link productionKeyedRegisterSeams}
 * @returns the register's reads and writes
 */
export function keyedRegister<Document, Failure>({
  seams,
}: {
  seams: KeyedRegisterSeams<Document, Failure>;
}): KeyedRegisterOperations<Document, Failure> {
  return { ...readOperations({ seams }), ...writeOperations({ seams }), ...moveOperation({ seams }) };
}

/**
 * The production seams for one register: the real store a home selects, the domain's own directory read and decoder.
 *
 * @param register which register's rows
 * @param readImport the domain's read of its old directory, kept in a `*HomeImport.ts` module
 * @param decodeStored the domain's decoder for one stored document
 * @param errors the domain's failure factories
 * @returns the seams {@link keyedRegister} runs over
 */
export function productionKeyedRegisterSeams<Document, Failure>({
  decodeStored,
  errors,
  register,
  readImport,
}: {
  decodeStored: KeyedRegisterSeams<Document, Failure>["decodeStored"];
  errors: KeyedRegisterErrorFactories<Failure>;
  register: KeyedRegisterId;
  readImport: KeyedRegisterSeams<Document, Failure>["readImport"];
}): KeyedRegisterSeams<Document, Failure> {
  return {
    connect: async ({ home }) => {
      const client = await connectStore({ home });
      if (client.isErr()) {
        return err(errors.storeUnavailable({ doing: "be opened", reason: client.error.message }));
      }
      return ok(keyedRegisterRowsOver({ client: client.value, register }));
    },
    decodeStored,
    errors,
    readImport,
  };
}
