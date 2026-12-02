/**
 * The strict reads a carry takes over the description-review receipt store, and the one kind of file they pass over.
 *
 * Every read here refuses on a file that does not read, so a corrupt newer review is never skipped in favour of an
 * older one. The single exception is a file that provably claims a schema the reader never takes: it parses as a JSON
 * object whose top-level `schemaVersion` is an integer below the reader's threshold. For a carry that threshold is 2,
 * the first schema whose manifest a write builds, so a retired schema-1 file can neither be the newest review of the
 * same description nor hide one; for a unit carry it is 6, the first schema storing a unit ledger. A retired file a
 * carry passes over is named in the write's output, never read as a pass.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import type { DescriptionReviewError } from "./descriptionReviewErrors.js";
import { readReceipt, receiptsDirectory } from "./descriptionReviewStore.js";
import type { DescriptionReviewReceipt } from "./descriptionReviewTypes.js";

/** The oldest receipt schema a carry reads; a file claiming an earlier one is retired, never a carry candidate. */
const OLDEST_CARRIABLE_RECEIPT_SCHEMA = 2;

/** The receipt schema that stores a unit ledger; no earlier one can be a unit carry's source or a later failure. */
const UNIT_LEDGER_RECEIPT_SCHEMA = 6;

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
  let parsed: unknown;
  try {
    parsed = safeJsonParse({ label: "description review receipt", text: readFileSync(path, "utf8") });
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const version = parsed["schemaVersion"];
  if (typeof version !== "number" || !Number.isInteger(version) || version >= minimumSchemaVersion) {
    return undefined;
  }
  return version;
}

/** A stored file a carry's listing passed over because its schema is retired, with why. */
interface SkippedDescriptionReviewReceipt {
  readonly path: string;
  readonly schemaVersion: number;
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
 * The one line a write prints for every retired receipt a carry passed over: their count and the directory holding
 * them, never one line per file, so a store full of them is not a wall above every write. `review-status` names each.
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
    `skipped ${String(skippedReceipts.length)} retired description-review receipt(s) under ${receiptsDirectory({ home })}: ` +
      `each claims a top-level schemaVersion below ${String(OLDEST_CARRIABLE_RECEIPT_SCHEMA)}, so none is a carry's ` +
      "source; `slopweaver github pr review-status` names each",
  ];
}

/** The retired file at `path`, when it is one a carry passes over. */
function retiredReceiptAt({ path }: { path: string }): SkippedDescriptionReviewReceipt | undefined {
  const retired = receiptSchemaBefore({ minimumSchemaVersion: OLDEST_CARRIABLE_RECEIPT_SCHEMA, path });
  if (retired === undefined) {
    return undefined;
  }
  return {
    path,
    reason:
      `top-level schemaVersion ${String(retired)} predates the oldest carriable description-review receipt ` +
      `schema ${String(OLDEST_CARRIABLE_RECEIPT_SCHEMA)}, so it is never a carry's source`,
    schemaVersion: retired,
  };
}

/**
 * The receipt stored under one manifest digest, read as strictly as `readReceipt` reads it, bar a retired file there,
 * which answers undefined: it can never cover a write, and {@link readEveryReceipt} names it beside the decision.
 *
 * @param home the state home
 * @param manifestSha256 the digest of the manifest a write would send
 * @returns the receipt; `undefined` when none is stored or the file there is retired; an error when it does not read
 */
export function readCarriableExactReceipt({
  home,
  manifestSha256,
}: {
  home: string;
  manifestSha256: string;
}): Result<DescriptionReviewReceipt | undefined, DescriptionReviewError> {
  const path = join(receiptsDirectory({ home }), `${manifestSha256}.json`);
  if (existsSync(path) && retiredReceiptAt({ path }) !== undefined) {
    return ok(undefined);
  }
  return readReceipt({ home, manifestSha256 });
}

/**
 * Every receipt in the store a carry may read, strictly. Unlike `listReadableReceipts`, one file that does not read
 * refuses the whole listing; the one exception is a retired file, passed over and named. A file of a known or future
 * schema that fails its shape still refuses, whatever its manifest claims.
 *
 * @returns the readable receipts with the retired files passed over, or the first file that does not read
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
    const retired = retiredReceiptAt({ path: join(directory, name) });
    if (retired !== undefined) {
      skipped.push(retired);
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
 * Every receipt a unit carry could read, strictly. A file whose top-level `schemaVersion` is an integer below 6 is
 * skipped, because a source and a later failure both need the unit ledger only schemas 6 and 7 store. Every other
 * file that does not read refuses the whole listing, exactly as {@link readEveryReceipt} does: one that does not
 * parse, is not an object, carries no integer `schemaVersion`, claims a schema above 7, or claims 6 or 7 and fails its
 * shape or hash.
 *
 * @returns every stored schema-6 and schema-7 receipt, or the first file that does not read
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
    if (
      receiptSchemaBefore({ minimumSchemaVersion: UNIT_LEDGER_RECEIPT_SCHEMA, path: join(directory, name) }) !==
      undefined
    ) {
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
