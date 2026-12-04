/**
 * The strict reads a carry takes over the description-review receipt store, and the two kinds of file they pass over.
 *
 * Every read here refuses on a file that does not read, so a corrupt newer review is never skipped in favour of an
 * older one. The first exception is a file that provably claims a schema the reader never takes: it parses as a JSON
 * object whose top-level `schemaVersion` is an integer below the reader's threshold. For a carry that threshold is 2,
 * the first schema whose manifest a write builds, so a retired schema-1 file can neither be the newest review of the
 * same description nor hide one; for a unit carry it is 8, the first schema storing a unit ledger with its head branch.
 *
 * The second is a receipt a NEWER checkout wrote: a JSON object whose top-level `preparationSchemaVersion` is an
 * integer above {@link NEWEST_PREPARATION_SCHEMA}. Measured: the first schema-10 receipt in the shared home refused
 * every description write from a checkout reading schema 9 at most, because every write reads every stored receipt.
 * The residue, stated: an older checkout carrying over the same description then never sees that newer review's
 * verdict, so the skip is named until the checkout pulls or rebases. A file answering a packet schema this checkout
 * knows is read strictly exactly as before. A passed-over file is named in the write's output, never read as a pass.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import type { DescriptionReviewError } from "./descriptionReviewErrors.js";
import { NEWEST_PREPARATION_SCHEMA } from "./descriptionReviewShapes.js";
import { readReceipt, receiptsDirectory } from "./descriptionReviewStore.js";
import type { DescriptionReviewReceipt } from "./descriptionReviewTypes.js";

/** The oldest receipt schema a carry reads; a file claiming an earlier one is retired, never a carry candidate. */
const OLDEST_CARRIABLE_RECEIPT_SCHEMA = 2;

/**
 * The receipt schema that stores a unit ledger AND the head branch a source must share; no earlier one can be a unit
 * carry's source or a later failure, so the unit carry's listing never reads one.
 */
const UNIT_LEDGER_RECEIPT_SCHEMA = 8;

/** One stored file parsed as a JSON object, or undefined when it does not parse as one, so the strict read decides. */
function storedRecordAt({ path }: { path: string }): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = safeJsonParse({ label: "description review receipt", text: readFileSync(path, "utf8") });
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

/** An integer field of a stored record, or undefined when the field is absent or not an integer. */
function integerField({ record, key }: { record: Record<string, unknown>; key: string }): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/**
 * The schema one stored file provably claims below a threshold: it parses as a JSON object whose top-level
 * `schemaVersion` is an integer under `minimumSchemaVersion`. Anything else answers undefined, so the strict read
 * decides it.
 *
 * @param path the stored receipt file
 * @param minimumSchemaVersion the first schema the caller still reads strictly
 * @returns the file's schema when it is below that threshold, else undefined
 */
function receiptSchemaBefore({
  path,
  minimumSchemaVersion,
}: {
  path: string;
  minimumSchemaVersion: number;
}): number | undefined {
  const record = storedRecordAt({ path });
  if (record === undefined) {
    return undefined;
  }
  const version = integerField({ key: "schemaVersion", record });
  return version !== undefined && version < minimumSchemaVersion ? version : undefined;
}

/**
 * The packet schema one stored file provably answered past this checkout's newest: it parses as a JSON object whose
 * top-level `preparationSchemaVersion` is an integer above {@link NEWEST_PREPARATION_SCHEMA}. Anything else answers
 * undefined, so the strict read decides it, and a receipt over a packet schema this checkout knows is refused as
 * before when it fails its shape.
 *
 * @param path the stored receipt file
 * @returns the newer packet schema the file answered, else undefined
 */
export function newerPacketSchemaAt({ path }: { path: string }): number | undefined {
  const record = storedRecordAt({ path });
  if (record === undefined) {
    return undefined;
  }
  const packet = integerField({ key: "preparationSchemaVersion", record });
  return packet !== undefined && packet > NEWEST_PREPARATION_SCHEMA ? packet : undefined;
}

/** A stored file a carry's listing passed over because no carry here reads its schema, with why. */
interface SkippedDescriptionReviewReceipt {
  readonly path: string;
  readonly reason: string;
}

/**
 * Every receipt a carry may read, and the retired files it passed over, each named for the write's output.
 *
 * @internal — named only through {@link readEveryReceipt}'s signature
 */
export interface DescriptionReviewReceiptListing {
  readonly receipts: readonly DescriptionReviewReceipt[];
  readonly skipped: readonly SkippedDescriptionReviewReceipt[];
}

/**
 * The line a write and `review-status` print for one retired receipt a carry passed over.
 *
 * @param skipped the file the listing passed over
 * @returns `skipped <path>: <why>`
 */
export function skippedDescriptionReviewReceiptLine({ skipped }: { skipped: SkippedDescriptionReviewReceipt }): string {
  return `skipped ${skipped.path}: ${skipped.reason}`;
}

/**
 * The one line a write prints for every receipt a carry passed over: their count and the directory holding them,
 * never one line per file, so a store full of them is not a wall above every write. `review-status` names each.
 *
 * @param home the state home whose receipts the carries read
 * @param skippedReceipts one entry per passed-over file
 * @returns no line when nothing was passed over, else the one summary line
 */
export function retiredReceiptsSummary({
  home,
  skippedReceipts,
}: {
  home: string;
  skippedReceipts: readonly string[];
}): readonly string[] {
  if (skippedReceipts.length === 0) {
    return [];
  }
  return [
    `skipped ${String(skippedReceipts.length)} description-review receipt(s) under ${receiptsDirectory({ home })}: ` +
      `each claims a top-level schemaVersion below ${String(OLDEST_CARRIABLE_RECEIPT_SCHEMA)} or answered a packet ` +
      `schema above ${String(NEWEST_PREPARATION_SCHEMA)}, so none is a carry's source here; ` +
      "`slopweaver github pr review-status` names each",
  ];
}

/** The file at `path`, when it is one a carry passes over: a retired receipt, or one a newer checkout wrote. */
function passedOverReceiptAt({ path }: { path: string }): SkippedDescriptionReviewReceipt | undefined {
  const retired = receiptSchemaBefore({ minimumSchemaVersion: OLDEST_CARRIABLE_RECEIPT_SCHEMA, path });
  if (retired !== undefined) {
    return {
      path,
      reason:
        `top-level schemaVersion ${String(retired)} predates the oldest carriable description-review receipt ` +
        `schema ${String(OLDEST_CARRIABLE_RECEIPT_SCHEMA)}, so it is never a carry's source`,
    };
  }
  const newer = newerPacketSchemaAt({ path });
  if (newer !== undefined) {
    return {
      path,
      reason:
        `it answered a schema-${String(newer)} packet, newer than the schema ${String(NEWEST_PREPARATION_SCHEMA)} this ` +
        "checkout reads, so it is never a carry's source here; pull or rebase to read it",
    };
  }
  return undefined;
}

/**
 * Every receipt in the store a write or a carry may read, strictly. A write reads the whole store because a receipt
 * is keyed by the evidence-bound manifest its review read, which a write cannot rebuild, so the receipt covering it
 * is found by matching rather than by its file name. Unlike `listReadableReceipts`, one file that does not read
 * refuses the whole listing; the exceptions are a retired file and a newer checkout's, each passed over and named. A
 * file of a known or future receipt schema over a packet schema this checkout knows still refuses when it fails its
 * shape, whatever its manifest claims.
 *
 * @returns the readable receipts with the passed-over files named, or the first file that does not read
 */
export function readEveryReceipt({
  home,
}: {
  home: string;
}): Result<DescriptionReviewReceiptListing, DescriptionReviewError> {
  const directory = receiptsDirectory({ home });
  if (!existsSync(directory)) {
    return ok({ receipts: [], skipped: [] });
  }
  const receipts: DescriptionReviewReceipt[] = [];
  const skipped: SkippedDescriptionReviewReceipt[] = [];
  for (const name of readdirSync(directory).filter((one) => one.endsWith(".json"))) {
    const passedOver = passedOverReceiptAt({ path: join(directory, name) });
    if (passedOver !== undefined) {
      skipped.push(passedOver);
      continue;
    }
    const read = readReceipt({ home, manifestSha256: name.slice(0, -".json".length) });
    if (read.isErr()) {
      return err(read.error);
    }
    if (read.value !== undefined) {
      receipts.push(read.value);
    }
  }
  return ok({ receipts, skipped });
}

/**
 * Every receipt a unit carry could read, strictly. A file whose top-level `schemaVersion` is an integer below 8 is
 * skipped, because a source and a later failure both need the unit ledger and head branch only schema 8 stores; so is
 * a newer checkout's receipt, which {@link readEveryReceipt} names on the same write. Every other file that does not
 * read refuses the whole listing, exactly as {@link readEveryReceipt} does: one that does not parse, is not an object,
 * carries no integer `schemaVersion`, claims a schema above 8, or claims 8 and fails its shape or hash.
 *
 * @returns every stored schema-8 receipt, or the first file that does not read
 */
export function readUnitLedgerReceipts({
  home,
}: {
  home: string;
}): Result<readonly DescriptionReviewReceipt[], DescriptionReviewError> {
  const directory = receiptsDirectory({ home });
  if (!existsSync(directory)) {
    return ok([]);
  }
  const receipts: DescriptionReviewReceipt[] = [];
  for (const name of readdirSync(directory).filter((one) => one.endsWith(".json"))) {
    const path = join(directory, name);
    const beforeLedger = receiptSchemaBefore({ minimumSchemaVersion: UNIT_LEDGER_RECEIPT_SCHEMA, path });
    if (beforeLedger !== undefined || newerPacketSchemaAt({ path }) !== undefined) {
      continue;
    }
    const read = readReceipt({ home, manifestSha256: name.slice(0, -".json".length) });
    if (read.isErr()) {
      return err(read.error);
    }
    if (read.value !== undefined) {
      receipts.push(read.value);
    }
  }
  return ok(receipts);
}
