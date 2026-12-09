/**
 * The Postgres half of the per-key registers (`./keyedRegister.ts`): the `keyed_register` statements one open
 * connection runs for ONE register, and the row shapes they answer in. The orchestration — the one-time import, the
 * compare-and-set, the refusals — is that module's; this one only speaks SQL.
 *
 * Every statement goes through Drizzle's parameterised builders, and every throw becomes a {@link StoreStepFailure},
 * never an empty answer. Keys are ordered and compared under the `"C"` collation — byte order — so a page boundary
 * means the same thing on every install whatever its database locale, and the in-memory fake
 * (`src/__tests__/keyedRegisterFake.ts`) can order exactly as Postgres does.
 */
import { and, asc, eq, gt, type SQL, sql, TransactionRollbackError } from "drizzle-orm";

import type { Result } from "#lib/result.js";

import type { StoreClient, StoreWriter } from "./client.js";
import { type ImportOnceRows, type StoreStepFailure, storeStep } from "./registerImport.js";
import { importOnceScopedRowsOver } from "./registerImportRows.js";
import { type KeyedRegisterId, keyedRegisterTable } from "./schema/keyedRegister.js";

/** One stored row as the store returned it: the raw document, undecoded, with its revision and timestamps. */
export interface StoredKeyedRow {
  readonly key: string;
  /** `unknown` on purpose — `jsonb` is not validation, so every reader decodes it. */
  readonly document: unknown;
  readonly revision: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * One record a register's one-time import writes: the key its file name carried, the file's PARSED JSON value, and —
 * when the domain keeps one — the file's modification time, which becomes the row's `created_at` and `updated_at`.
 */
export interface KeyedImportRecord {
  readonly key: string;
  readonly value: unknown;
  readonly updatedAt?: Date;
}

/** What one {@link KeyedRegisterRows.move} did: moved to one named key, or left the row exactly where it stood. */
type KeyedMove =
  { readonly kind: "moved"; readonly toKey: string } | { readonly kind: "conflict" } | { readonly kind: "taken" };

/** The two document fields a register is looked up by, each behind its own partial index (`./schema/keyedRegister.ts`). */
export type KeyedDocumentField = "sessionId" | "retiredAtIso";

/** The row operations one open connection offers for one register, its import marker, and the handle that closes it. */
export interface KeyedRegisterRows extends ImportOnceRows<KeyedImportRecord> {
  /** The row under `key`, or undefined when there is none. */
  readonly get: (request: { readonly key: string }) => Promise<Result<StoredKeyedRow | undefined, StoreStepFailure>>;
  /** At most `limit` rows in key order, after `afterKey` and starting with `keyPrefix` when either is given. */
  readonly list: (request: {
    readonly keyPrefix: string | undefined;
    readonly afterKey: string | undefined;
    readonly limit: number;
  }) => Promise<Result<readonly StoredKeyedRow[], StoreStepFailure>>;
  /** Insert at revision 1 unless the key is taken; undefined when it was. */
  readonly insert: (request: {
    readonly key: string;
    readonly document: unknown;
  }) => Promise<Result<StoredKeyedRow | undefined, StoreStepFailure>>;
  /** Replace iff the row is still at `expectedRevision`, bumping it; undefined when it was not. */
  readonly update: (request: {
    readonly key: string;
    readonly document: unknown;
    readonly expectedRevision: number;
  }) => Promise<Result<StoredKeyedRow | undefined, StoreStepFailure>>;
  /** Delete iff the row is still at `expectedRevision`; false when it was not, or is gone. */
  readonly remove: (request: {
    readonly key: string;
    readonly expectedRevision: number;
  }) => Promise<Result<boolean, StoreStepFailure>>;
  /**
   * In ONE transaction, delete `fromKey` iff it is still at `expectedRevision` and insert its document under the first
   * of `toKeys` that is free, at revision 1. `conflict` when the row moved or is gone, `taken` when every `toKeys`
   * name is (the delete is rolled back, so the row still stands): no state where the row is in neither place.
   */
  readonly move: (request: {
    readonly fromKey: string;
    readonly expectedRevision: number;
    readonly toKeys: readonly string[];
  }) => Promise<Result<KeyedMove, StoreStepFailure>>;
  /** Every row whose document's `field` equals `value` (null: is unset), in key order. */
  readonly findByDocumentField: (request: {
    readonly field: KeyedDocumentField;
    readonly value: string | null;
  }) => Promise<Result<readonly StoredKeyedRow[], StoreStepFailure>>;
  readonly close: () => Promise<void>;
}

/**
 * Rows per import statement: each binds six parameters, so a thousand stays far inside the 65,535 one statement
 * allows.
 */
const IMPORT_CHUNK_ROWS = 1_000;

/** The columns every statement returns, so a read and a write answer in one shape. */
const RETURNED = {
  createdAt: keyedRegisterTable.createdAt,
  document: keyedRegisterTable.document,
  key: keyedRegisterTable.key,
  revision: keyedRegisterTable.revision,
  updatedAt: keyedRegisterTable.updatedAt,
};

/** The key under byte order, the one ordering a page boundary may be judged by. */
const KEY_BYTES = sql`${keyedRegisterTable.key} collate "C"`;

/**
 * The document field a lookup names, spelled exactly as the partial index's expression so the planner can use it.
 *
 * @param field one of the two indexed fields
 * @returns the `document->>'<field>'` expression
 */
function documentFieldOf({ field }: { field: KeyedDocumentField }): SQL {
  // A closed union of two literals, never input: spelled raw so it matches the index expression byte for byte.
  return sql.raw(`(document->>'${field}')`);
}

/**
 * Insert the import's records in file order, inside the transaction that won the marker.
 *
 * @param tx the transaction that won the marker
 * @param register which register the rows belong to
 * @param records the import records
 */
async function insertImported({
  tx,
  register,
  records,
}: {
  tx: StoreWriter;
  register: KeyedRegisterId;
  records: readonly KeyedImportRecord[];
}): Promise<void> {
  const rows = records.map((record) => ({
    document: record.value,
    key: record.key,
    register,
    revision: 1,
    ...(record.updatedAt === undefined ? {} : { createdAt: record.updatedAt, updatedAt: record.updatedAt }),
  }));
  for (let at = 0; at < rows.length; at += IMPORT_CHUNK_ROWS) {
    await tx
      .insert(keyedRegisterTable)
      .values(rows.slice(at, at + IMPORT_CHUNK_ROWS))
      .onConflictDoNothing();
  }
}

/**
 * One register's own rows: the predicate every statement starts from.
 *
 * @param register which register
 * @returns the predicate
 */
function registerScope({ register }: { register: KeyedRegisterId }): SQL {
  return eq(keyedRegisterTable.register, register);
}

/**
 * One row of one register: the predicate a keyed statement addresses.
 *
 * @param register which register
 * @param key the row's key
 * @returns the predicate
 */
function keyScope({ register, key }: { register: KeyedRegisterId; key: string }): SQL {
  return and(registerScope({ register }), eq(keyedRegisterTable.key, key))!;
}

/**
 * The three read statements over one open client.
 *
 * @param client the open store connection
 * @param register which register's rows
 * @returns `get`, `list` and `findByDocumentField`
 */
function readStatements({
  client,
  register,
}: {
  client: StoreClient;
  register: KeyedRegisterId;
}): Pick<KeyedRegisterRows, "findByDocumentField" | "get" | "list"> {
  const table = keyedRegisterTable;
  const mine = registerScope({ register });
  return {
    findByDocumentField: ({ field, value }) =>
      storeStep({
        doing: `look up the ${register} register by ${field}`,
        statement: () =>
          client.db
            .select(RETURNED)
            .from(table)
            .where(
              and(
                mine,
                value === null
                  ? sql`${documentFieldOf({ field })} is null`
                  : sql`${documentFieldOf({ field })} = ${value}`,
              ),
            )
            .orderBy(asc(KEY_BYTES)),
      }),
    get: ({ key }) =>
      storeStep({
        doing: `read the ${register} register`,
        statement: async () =>
          (await client.db.select(RETURNED).from(table).where(keyScope({ key, register })).limit(1))[0],
      }),
    list: ({ keyPrefix, afterKey, limit }) =>
      storeStep({
        doing: `list the ${register} register`,
        statement: () =>
          client.db
            .select(RETURNED)
            .from(table)
            .where(
              and(
                mine,
                keyPrefix === undefined ? undefined : sql`starts_with(${table.key}, ${keyPrefix})`,
                afterKey === undefined ? undefined : gt(KEY_BYTES, afterKey),
              ),
            )
            .orderBy(asc(KEY_BYTES))
            .limit(limit),
      }),
  };
}

/**
 * The three write statements over one open client: insert-if-absent, and the compare-and-set and compare-and-delete
 * that each name the revision they replace.
 *
 * @param client the open store connection
 * @param register which register's rows
 * @returns `insert`, `update` and `remove`
 */
function writeStatements({
  client,
  register,
}: {
  client: StoreClient;
  register: KeyedRegisterId;
}): Pick<KeyedRegisterRows, "insert" | "remove" | "update"> {
  const table = keyedRegisterTable;
  return {
    insert: ({ key, document }) =>
      storeStep({
        doing: `write the ${register} register`,
        statement: async () =>
          (
            await client.db
              .insert(table)
              .values({ document, key, register, revision: 1 })
              .onConflictDoNothing()
              .returning(RETURNED)
          )[0],
      }),
    remove: ({ key, expectedRevision }) =>
      storeStep({
        doing: `delete from the ${register} register`,
        statement: async () =>
          (
            await client.db
              .delete(table)
              .where(and(keyScope({ key, register }), eq(table.revision, expectedRevision)))
              .returning({ key: table.key })
          ).length > 0,
      }),
    update: ({ key, document, expectedRevision }) =>
      storeStep({
        doing: `write the ${register} register`,
        statement: async () =>
          (
            await client.db
              .update(table)
              .set({ document, revision: sql`${table.revision} + 1`, updatedAt: sql`now()` })
              .where(and(keyScope({ key, register }), eq(table.revision, expectedRevision)))
              .returning(RETURNED)
          )[0],
      }),
  };
}

/**
 * The move statement over one open client: a compare-and-delete and an insert under the first free key, one
 * transaction, rolled back when no key is free.
 *
 * @param client the open store connection
 * @param register which register's rows
 * @returns `move`
 */
function moveStatement({
  client,
  register,
}: {
  client: StoreClient;
  register: KeyedRegisterId;
}): Pick<KeyedRegisterRows, "move"> {
  const table = keyedRegisterTable;
  return {
    move: ({ fromKey, expectedRevision, toKeys }) =>
      storeStep({
        doing: `move a row within the ${register} register`,
        statement: async (): Promise<KeyedMove> => {
          try {
            return await client.db.transaction(async (tx): Promise<KeyedMove> => {
              const removed = await tx
                .delete(table)
                .where(and(keyScope({ key: fromKey, register }), eq(table.revision, expectedRevision)))
                .returning({ document: table.document });
              const moving = removed[0];
              if (moving === undefined) {
                return { kind: "conflict" };
              }
              for (const toKey of toKeys) {
                const landed = await tx
                  .insert(table)
                  .values({ document: moving.document, key: toKey, register, revision: 1 })
                  .onConflictDoNothing()
                  .returning({ key: table.key });
                if (landed.length > 0) {
                  return { kind: "moved", toKey };
                }
              }
              // Throws drizzle's own rollback error, so the delete above never commits. Nothing else in this
              // transaction rolls back, so that error is exactly "every key is taken".
              tx.rollback();
              return { kind: "taken" };
            });
          } catch (cause) {
            if (cause instanceof TransactionRollbackError) {
              return { kind: "taken" };
            }
            throw cause;
          }
        },
      }),
  };
}

/**
 * The row operations over one open client, addressing one register's rows.
 *
 * @param client the open store connection
 * @param register which register's rows
 * @returns the operations, and the close the caller owns
 */
export function keyedRegisterRowsOver({
  client,
  register,
}: {
  client: StoreClient;
  register: KeyedRegisterId;
}): KeyedRegisterRows {
  return {
    ...importOnceScopedRowsOver<KeyedImportRecord>({
      client,
      insertRecords: ({ tx, records }) => insertImported({ records, register, tx }),
      register,
      rowsDeletable: true,
      scope: registerScope({ register }),
      table: keyedRegisterTable,
    }),
    ...readStatements({ client, register }),
    ...writeStatements({ client, register }),
    ...moveStatement({ client, register }),
    close: () => client.close(),
  };
}
