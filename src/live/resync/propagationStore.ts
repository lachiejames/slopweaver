/**
 * Corpus propagation over the store: one record per sync (`recipe-propagation-records`) and every judgement pass
 * (`recipe-propagation-batches`), both `keyed_register` registers (`src/store/keyedRegister.ts`).
 *
 * - A RECORD is written once under its `propagationId`. A repeat write of the same sync with the same content is
 *   success; one with different content is `FILE_INVALID`, because a record is evidence an open pass may not have read.
 * - A BATCH lives under its `batchId` and carries `retiredAtIso`: `null` for the ONE open pass, the instant it retired
 *   otherwise. Opening is an insert, joining, seating and confirming are compare-and-sets pinned to the revision read,
 *   and retiring is the compare-and-set that stamps `retiredAtIso`. The store's partial unique index admits at most
 *   one row with `retiredAtIso` null, so a second open is refused as `BATCH_ALREADY_OPEN` by the store itself — this
 *   port does not re-check it (an index is the only check a race cannot slip between).
 *
 * The batch lock (`cli/commands/automation/propagateRun.ts`'s `BATCH_LOCK_KEY`) still serialises every batch
 * read-judge-write, so a conflict under it means another vintage wrote, and refusing is right. Nothing is retried.
 * Every store failure is `PROPAGATION_STORE_UNAVAILABLE`; nothing reads the retired `live/recipe/propagation/` files
 * after their one-time import (`./propagationHomeImport.ts`).
 */
import { isDeepStrictEqual } from "node:util";

import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import {
  type KeyedRegisterErrorFactories,
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../../store/keyedRegister.js";
import {
  type PropagationBatch,
  type PropagationRecord,
  parsePropagationBatch,
  parsePropagationRecord,
  type StoredPropagationBatch,
  UNPARSEABLE_IMPORT_FIELD,
} from "./propagationBatch.js";
import { type PropagationError, PropagationErrors } from "./propagationErrors.js";
import { propagationBatchesImport, propagationRecordsImport } from "./propagationHomeImport.js";

/** The one door every propagation reader and writer goes through. */
export interface PropagationPort {
  /** Record one sync's propagation, once. */
  readonly writeRecord: (request: {
    readonly home: string;
    readonly record: PropagationRecord;
  }) => Promise<Result<void, PropagationError>>;
  /** One sync's record, or `undefined` when none was written. */
  readonly readRecord: (request: {
    readonly home: string;
    readonly propagationId: string;
  }) => Promise<Result<PropagationRecord | undefined, PropagationError>>;
  /** The open pass and its revision, or `undefined` when none is open. A corrupt one REFUSES, never reads as none. */
  readonly readActiveBatch: (request: {
    readonly home: string;
  }) => Promise<Result<{ readonly batch: PropagationBatch; readonly revision: number } | undefined, PropagationError>>;
  /** Open a pass (`expectedRevision: null`) or replace the open one; answers the new revision. Never retried. */
  readonly writeActiveBatch: (request: {
    readonly home: string;
    readonly batch: PropagationBatch;
    readonly expectedRevision: number | null;
  }) => Promise<Result<number, PropagationError>>;
  /** Retire the open pass in its final state: one compare-and-set stamping `retiredAtIso`. */
  readonly retireActiveBatch: (request: {
    readonly home: string;
    readonly batch: PropagationBatch;
    readonly expectedRevision: number;
    readonly retiredAtIso: string;
  }) => Promise<Result<void, PropagationError>>;
}

/** The two registers the port runs over. */
export interface PropagationRegisters {
  readonly records: KeyedRegisterOperations<PropagationRecord, PropagationError>;
  readonly batches: KeyedRegisterOperations<StoredPropagationBatch, PropagationError>;
}

/**
 * Where a stored row is said to live, in a refusal.
 *
 * @param register which register
 * @param key the row's key
 * @returns the store address
 */
function rowSource({ register, key }: { register: string; key: string }): string {
  return `the store's ${register} row ${key}`;
}

/** A stored document the import marked unparseable, as the reason it is; `undefined` for any other document. */
function unparseableImportReason({ value }: { value: unknown }): string | undefined {
  if (isRecord(value) && typeof value[UNPARSEABLE_IMPORT_FIELD] === "string") {
    return value[UNPARSEABLE_IMPORT_FIELD];
  }
  return undefined;
}

/**
 * Decode one stored propagation record under the id it is keyed by.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the record, or why it is not one
 */
function decodeStoredPropagationRecord({
  key,
  value,
}: {
  key: string;
  value: unknown;
}): Result<PropagationRecord, PropagationError> {
  const path = rowSource({ key, register: "recipe-propagation-records" });
  const unparseable = unparseableImportReason({ value });
  if (unparseable !== undefined) {
    return err(PropagationErrors.fileInvalid({ path, reasons: [unparseable] }));
  }
  const parsed = parsePropagationRecord({ value });
  if (parsed.isErr()) {
    return err(PropagationErrors.fileInvalid({ path, reasons: parsed.error }));
  }
  if (parsed.value.propagationId !== key) {
    return err(PropagationErrors.fileInvalid({ path, reasons: [`it records ${parsed.value.propagationId}`] }));
  }
  return ok(parsed.value);
}

/**
 * Decode one stored batch: its `retiredAtIso`, and the batch itself (a v1 batch transformed on the way, as ever).
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the batch, or why it is not one
 */
function decodeStoredPropagationBatch({
  key,
  value,
}: {
  key: string;
  value: unknown;
}): Result<StoredPropagationBatch, PropagationError> {
  const path = rowSource({ key, register: "recipe-propagation-batches" });
  const unparseable = unparseableImportReason({ value });
  if (unparseable !== undefined) {
    return err(PropagationErrors.fileInvalid({ path, reasons: [unparseable] }));
  }
  if (!isRecord(value)) {
    return err(PropagationErrors.fileInvalid({ path, reasons: ["not a JSON object"] }));
  }
  const { retiredAtIso, ...rest } = value;
  if (retiredAtIso !== null && typeof retiredAtIso !== "string") {
    return err(PropagationErrors.fileInvalid({ path, reasons: ["retiredAtIso: not an instant or null"] }));
  }
  const parsed = parsePropagationBatch({ value: rest });
  if (parsed.isErr()) {
    return err(PropagationErrors.fileInvalid({ path, reasons: parsed.error }));
  }
  return ok({ ...parsed.value, retiredAtIso });
}

/**
 * The failures both registers share: an outage, an unreadable import, and a row that will not decode.
 *
 * @param register which register, for a decode refusal
 * @returns those three factories
 */
function sharedErrors({
  register,
}: {
  register: string;
}): Pick<KeyedRegisterErrorFactories<PropagationError>, "importUnreadable" | "invalid" | "storeUnavailable"> {
  return {
    importUnreadable: ({ source, detail }) => PropagationErrors.importUnreadable({ detail, source }),
    invalid: ({ key, detail }) =>
      PropagationErrors.fileInvalid({ path: rowSource({ key, register }), reasons: [detail] }),
    storeUnavailable: ({ doing, reason }) => PropagationErrors.storeUnavailable({ doing, reason }),
  };
}

/**
 * The records register's seams bar the connection.
 *
 * @returns the import read, decoder and error factories
 */
export function propagationRecordDomainSeams(): Omit<
  KeyedRegisterSeams<PropagationRecord, PropagationError>,
  "connect"
> {
  const register = "recipe-propagation-records";
  return {
    decodeStored: ({ key, value }) => decodeStoredPropagationRecord({ key, value }),
    errors: {
      ...sharedErrors({ register }),
      alreadyExists: ({ key }) =>
        PropagationErrors.fileInvalid({
          path: rowSource({ key, register }),
          reasons: ["another writer recorded this sync between this write's read and its insert"],
        }),
      revisionConflict: ({ key }) =>
        PropagationErrors.fileInvalid({ path: rowSource({ key, register }), reasons: ["a record is never rewritten"] }),
    },
    readImport: ({ home }) => propagationRecordsImport({ home }),
  };
}

/**
 * The batches register's seams bar the connection.
 *
 * @returns the import read, decoder and error factories
 */
export function propagationBatchDomainSeams(): Omit<
  KeyedRegisterSeams<StoredPropagationBatch, PropagationError>,
  "connect"
> {
  return {
    decodeStored: ({ key, value }) => decodeStoredPropagationBatch({ key, value }),
    errors: {
      ...sharedErrors({ register: "recipe-propagation-batches" }),
      alreadyExists: ({ key }) => PropagationErrors.batchAlreadyOpen({ batchId: key }),
      revisionConflict: ({ key, expectedRevision }) =>
        PropagationErrors.batchRevisionConflict({ batchId: key, expectedRevision }),
    },
    readImport: ({ home }) => propagationBatchesImport({ home }),
  };
}

/**
 * Record one sync, once: an identical record already there is success, a different one a refusal.
 *
 * @param records the records register
 * @param home the state home
 * @param record what the sync re-derived
 * @returns nothing, or why it was not recorded
 */
async function writeRecordOnce({
  records,
  home,
  record,
}: {
  records: PropagationRegisters["records"];
  home: string;
  record: PropagationRecord;
}): Promise<Result<void, PropagationError>> {
  const existing = await records.get({ home, key: record.propagationId });
  if (existing.isErr()) {
    return err(existing.error);
  }
  if (existing.value !== undefined) {
    if (isDeepStrictEqual(existing.value.document, record)) {
      return ok(undefined);
    }
    return err(
      PropagationErrors.fileInvalid({
        path: rowSource({ key: record.propagationId, register: "recipe-propagation-records" }),
        reasons: ["already recorded with different content — a sync's record is written once"],
      }),
    );
  }
  const inserted = await records.insertIfAbsent({ document: record, home, key: record.propagationId });
  return inserted.map(() => undefined);
}

/**
 * The open pass: the one batch row whose `retiredAtIso` is null.
 *
 * @param batches the batches register
 * @param home the state home
 * @returns the batch and its revision, `undefined` when none is open, or why it could not be read
 */
async function openBatch({
  batches,
  home,
}: {
  batches: PropagationRegisters["batches"];
  home: string;
}): Promise<Result<{ readonly batch: PropagationBatch; readonly revision: number } | undefined, PropagationError>> {
  const found = await batches.findByDocumentField({ field: "retiredAtIso", home, value: null });
  if (found.isErr()) {
    return err(found.error);
  }
  const [first, ...more] = found.value;
  if (first === undefined) {
    return ok(undefined);
  }
  if (more.length > 0) {
    return err(
      PropagationErrors.fileInvalid({
        path: "the store's recipe-propagation-batches register",
        reasons: [`${String(found.value.length)} batches are open; the store admits one`],
      }),
    );
  }
  const { retiredAtIso: _open, ...batch } = first.document;
  return ok({ batch, revision: first.revision });
}

/**
 * The port over whichever registers it is handed — production's or a unit test's in-memory ones.
 *
 * @param registers the records and batches registers
 * @returns the port
 */
export function propagationPortOver({ registers }: { registers: PropagationRegisters }): PropagationPort {
  const { records, batches } = registers;
  return {
    readActiveBatch: ({ home }) => openBatch({ batches, home }),
    readRecord: async ({ home, propagationId }) => {
      const read = await records.get({ home, key: propagationId });
      return read.map((row) => row?.document);
    },
    retireActiveBatch: async ({ home, batch, expectedRevision, retiredAtIso }) => {
      const set = await batches.compareAndSet({
        document: { ...batch, retiredAtIso },
        expectedRevision,
        home,
        key: batch.batchId,
      });
      if (set.isErr()) {
        const conflict = set.error.code === "BATCH_REVISION_CONFLICT";
        return err(
          conflict ? PropagationErrors.batchRetireFailed({ batchId: batch.batchId, expectedRevision }) : set.error,
        );
      }
      return ok(undefined);
    },
    writeActiveBatch: async ({ home, batch, expectedRevision }) => {
      const document = { ...batch, retiredAtIso: null };
      const written =
        expectedRevision === null
          ? await batches.insertIfAbsent({ document, home, key: batch.batchId })
          : await batches.compareAndSet({ document, expectedRevision, home, key: batch.batchId });
      return written.map((row) => row.revision);
    },
    writeRecord: ({ home, record }) => writeRecordOnce({ home, record, records }),
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port every propagation reader and writer is handed
 */
export function propagationPort(): PropagationPort {
  return propagationPortOver({
    registers: {
      batches: keyedRegister({
        seams: productionKeyedRegisterSeams({
          ...propagationBatchDomainSeams(),
          register: "recipe-propagation-batches",
        }),
      }),
      records: keyedRegister({
        seams: productionKeyedRegisterSeams({
          ...propagationRecordDomainSeams(),
          register: "recipe-propagation-records",
        }),
      }),
    },
  });
}
