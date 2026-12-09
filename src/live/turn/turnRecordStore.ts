/**
 * The plumbing every turn-record port (`./ports.ts`) is written over: the per-key registers and the ledgers as this
 * domain uses them, the failure factories that keep their refusals turn refusals, and the three operations more than
 * one port needs — an overwrite by compare-and-set, a whole stream read back as the text its file held, and an ask's
 * key.
 *
 * ## A register's document is `unknown`, and each port decodes it
 *
 * The registers are typed `unknown` so a port can read a row it refuses — a dispatch record at a stale schema version,
 * a marker that will not decode — and still overwrite it by its revision: a re-dispatch must replace exactly the record
 * that stopped decoding. Every port decodes on read, with its own decoder, and a decode failure is that one key's
 * `TURN_RECORD_INVALID`, never an outage.
 *
 * ## Writes are one statement and never retried
 *
 * {@link overwriteKeyed} reads the revision, then inserts or compares-and-sets once. A conflict is
 * `TURN_RECORD_REVISION_CONFLICT`: another process wrote between the read and the write, and re-judging is the caller's.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  type KeyedRegisterErrorFactories,
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
  type StoredKeyedDocument,
} from "../../store/keyedRegister.js";
import {
  forEachLedgerPage,
  type LedgerErrorFactories,
  type LedgerOperations,
  type LedgerSeams,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import type { KeyedRegisterId } from "../../store/schema/keyedRegister.js";
import type { LedgerId } from "../../store/schema/ledgerLine.js";
import type { AskIdentity } from "../ask/identity.js";
import { type TurnRecordError, TurnRecordErrors, type TurnRecordRegister } from "./turnRecordErrors.js";
import { UNPARSEABLE_IMPORT_FIELD } from "./turnRecordHomeImport.js";

/** One per-key turn register: raw documents, decoded by the port that reads them. */
export type TurnKeyedOps = KeyedRegisterOperations<unknown, TurnRecordError>;

/** One turn ledger. */
export type TurnLedgerOps = LedgerOperations<TurnRecordError>;

/** Lines per page when a stream is read back whole. */
const STREAM_PAGE_SIZE = 500;

/**
 * The key every per-ask record is stored under — the file-name stem the record had on disk, kept for parity: two
 * identities can share one stem (`C-A` + `B` and `C` + `A-B`), and a reader that cares filters by identity.
 *
 * @param identity the ask
 * @returns `<channel>-<messageTs>`
 */
export function askKeyOf({ identity }: { identity: Pick<AskIdentity, "channel" | "messageTs"> }): string {
  return `${identity.channel}-${identity.messageTs}`;
}

/**
 * The failure factories a per-key turn register is handed.
 *
 * @param register named in every failure message, so an outage says which store refused
 * @returns factories building {@link TurnRecordError}s that name it
 */
export function turnKeyedFactories({
  register,
}: {
  register: TurnRecordRegister;
}): KeyedRegisterErrorFactories<TurnRecordError> {
  return {
    alreadyExists: ({ key }) => TurnRecordErrors.alreadyExists({ key, register }),
    importUnreadable: ({ detail, source }) => TurnRecordErrors.importUnreadable({ detail, register, source }),
    invalid: ({ detail, key }) => TurnRecordErrors.invalid({ detail, key, register }),
    revisionConflict: ({ key }) => TurnRecordErrors.revisionConflict({ key, register }),
    storeUnavailable: ({ doing, reason }) => TurnRecordErrors.storeUnavailable({ doing, reason, register }),
  };
}

/**
 * The failure factories a turn ledger is handed.
 *
 * @param register which ledger
 * @returns factories building {@link TurnRecordError}s that name it
 */
export function turnLedgerFactories({
  register,
}: {
  register: TurnRecordRegister;
}): LedgerErrorFactories<TurnRecordError> {
  return {
    alreadyAppended: ({ uniqueKey }) => TurnRecordErrors.alreadyExists({ key: uniqueKey, register }),
    importUnreadable: ({ detail, source }) => TurnRecordErrors.importUnreadable({ detail, register, source }),
    lineInvalid: ({ detail }) => TurnRecordErrors.invalid({ detail, key: "(line)", register }),
    storeUnavailable: ({ doing, reason }) => TurnRecordErrors.storeUnavailable({ doing, reason, register }),
  };
}

/**
 * The decoder every turn register stores with: the raw document, decoded later by its port.
 *
 * @param value the stored document
 * @returns the document unchanged
 */
export function rawTurnDocument({ value }: { readonly key: string; readonly value: unknown }): Result<unknown, never> {
  return ok(value);
}

/**
 * Why a stored document is the stand-in for a legacy file that was not JSON, or undefined when it is not one.
 *
 * @param value the stored document
 * @returns the import's reason, or undefined
 */
export function unparseableImportReason({ value }: { value: unknown }): string | undefined {
  if (typeof value !== "object" || value === null || !(UNPARSEABLE_IMPORT_FIELD in value)) {
    return undefined;
  }
  const reason: unknown = Reflect.get(value, UNPARSEABLE_IMPORT_FIELD);
  return typeof reason === "string" ? reason : "the retired file was not JSON";
}

/**
 * One per-key turn register over the production store.
 *
 * @param register which register (a per-key turn register id)
 * @param readImport its retired directory's reader (`./turnRecordHomeImport.ts`)
 * @returns the register's operations
 */
export function productionTurnKeyed({
  register,
  readImport,
}: {
  register: KeyedRegisterId & TurnRecordRegister;
  readImport: KeyedRegisterSeams<unknown, TurnRecordError>["readImport"];
}): TurnKeyedOps {
  return keyedRegister({
    seams: productionKeyedRegisterSeams({
      decodeStored: rawTurnDocument,
      errors: turnKeyedFactories({ register }),
      readImport,
      register,
    }),
  });
}

/**
 * One turn ledger over the production store.
 *
 * @param register which ledger
 * @param importFiles its retired files' listing (`./turnRecordHomeImport.ts`)
 * @returns the ledger's operations
 */
export function productionTurnLedger({
  register,
  importFiles,
}: {
  register: LedgerId & TurnRecordRegister;
  importFiles: LedgerSeams<TurnRecordError>["importFiles"];
}): TurnLedgerOps {
  return ledgerRegister({
    seams: productionLedgerSeams({ errors: turnLedgerFactories({ register }), importFiles, ledger: register }),
  });
}

/**
 * Write a document under a key whatever stands there now: insert when the key is free, else compare-and-set from the
 * revision just read. One write, never retried.
 *
 * @param register the per-key register
 * @param home the state home
 * @param document the document to store
 * @returns the stored row, or the refusal — a conflict when another process wrote between the read and the write
 */
export async function overwriteKeyed({
  register,
  home,
  key,
  document,
}: {
  register: TurnKeyedOps;
  home: string;
  key: string;
  document: unknown;
}): Promise<Result<StoredKeyedDocument<unknown>, TurnRecordError>> {
  const current = await register.get({ home, key });
  if (current.isErr()) {
    return err(current.error);
  }
  if (current.value === undefined) {
    return register.insertIfAbsent({ document, home, key });
  }
  return register.compareAndSet({ document, expectedRevision: current.value.revision, home, key });
}

/**
 * Every row of a per-key register whose key starts with a prefix, paged to the end.
 *
 * @param register the per-key register
 * @param home the state home
 * @param keyPrefix the prefix, or undefined for every row
 * @returns every row in key order, or the refusal (a row that will not decode cannot occur: documents are raw)
 */
export async function keyedRowsWithPrefix({
  register,
  home,
  keyPrefix,
}: {
  register: TurnKeyedOps;
  home: string;
  keyPrefix: string | undefined;
}): Promise<Result<readonly StoredKeyedDocument<unknown>[], TurnRecordError>> {
  const rows: StoredKeyedDocument<unknown>[] = [];
  let afterKey: string | undefined;
  for (;;) {
    const page = await register.list({ afterKey, home, keyPrefix, limit: STREAM_PAGE_SIZE });
    if (page.isErr()) {
      return err(page.error);
    }
    for (const row of page.value) {
      if (row.decoded.isErr()) {
        return err(row.decoded.error);
      }
      rows.push(row.decoded.value);
    }
    const last = page.value.at(-1);
    if (last === undefined || page.value.length < STREAM_PAGE_SIZE) {
      return ok(rows);
    }
    afterKey = last.key;
  }
}

/** One ledger stream read back: its lines as the text its file held, and how many lines were not UTF-8. */
export interface StreamText {
  /** Every readable line, newline-terminated, in seq order — what a file-shaped fold reads. */
  readonly text: string;
  /** Lines whose bytes were not UTF-8 (a torn multibyte tail): counted, never repaired. */
  readonly unreadable: number;
  /** When the stream's newest line was recorded, or undefined for an empty stream. */
  readonly lastRecordedAt: Date | undefined;
}

/**
 * One ledger stream read back whole, page by page, as the text the retired file held, so every line fold is unchanged.
 *
 * @param home the state home
 * @param stream the stream (an ask key)
 * @returns the stream's text, or the refusal
 */
export async function ledgerStreamText({
  ledger,
  home,
  stream,
}: {
  ledger: TurnLedgerOps;
  home: string;
  stream: string;
}): Promise<Result<StreamText, TurnRecordError>> {
  const lines: string[] = [];
  let unreadable = 0;
  let lastRecordedAt: Date | undefined;
  const read = await forEachLedgerPage({
    home,
    ledger,
    pageSize: STREAM_PAGE_SIZE,
    stream,
    visit: (page) => {
      for (const stored of page) {
        lastRecordedAt = stored.recordedAt;
        const text = ledgerLineText({ line: stored.line });
        if (text === undefined) {
          unreadable += 1;
          continue;
        }
        lines.push(`${text}\n`);
      }
    },
  });
  if (read.isErr()) {
    return err(read.error);
  }
  return ok({ lastRecordedAt, text: lines.join(""), unreadable });
}

/**
 * Append one line to an ask's stream of a turn ledger.
 *
 * @param home the state home
 * @param stream the stream (an ask key)
 * @param line the line, without its newline
 * @returns nothing, or the refusal
 */
export async function appendTurnLine({
  ledger,
  home,
  stream,
  line,
}: {
  ledger: TurnLedgerOps;
  home: string;
  stream: string;
  line: string;
}): Promise<Result<void, TurnRecordError>> {
  const appended = await ledger.append({ home, line, stream, uniqueKey: undefined });
  return appended.isErr() ? err(appended.error) : ok(undefined);
}
