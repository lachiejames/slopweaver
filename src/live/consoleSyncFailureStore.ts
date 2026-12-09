/**
 * Failed syncs started by the console, read back for the monitor sweep. The console writes both records itself
 * (`site/lib/consoleSyncFailureAppend.ts`), because the failure it records can be a verb that would not start; the
 * row shapes below are the ones that writer restates.
 *
 * Two records: the store's `console-sync-failures` ledger (`ledger_line`, one row per failure, in `seq` order) holds
 * each failure, and a file at the home root holds a failure the store REFUSED, with the error it refused with — so a
 * store that is not selected, or not answering, still leaves the failed run where the monitor reads. That file is the
 * record of a refusal, never a read fallback for the ledger: a ledger the store will not read is this reader's
 * {@link ConsoleSyncFailureStoreError}, and the file is read the same either way.
 *
 * ## Imported once
 *
 * The retired `live/console-sync-failures.jsonl` is imported by the ledger's first read
 * (`./consoleSyncFailureHomeImport.ts`) and never read again. Its `{"generation":…}` header line imports verbatim and is skipped here as it always was; so is
 * one on the first line of the fallback file, which no longer gains one.
 */
import { existsSync } from "node:fs";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { readJsonlLines } from "../corpus/corpusStore.js";
import { isRecord } from "../lib/parsers.js";
import { stateHomePaths } from "../stateHome.js";
import {
  forEachLedgerPage,
  type LedgerErrorFactories,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
} from "../store/ledgerRegister.js";
import { type ConsoleSyncFailureStoreError, ConsoleSyncFailureStoreErrors } from "./consoleSyncFailureErrors.js";
import { consoleSyncFailureImportFiles } from "./consoleSyncFailureHomeImport.js";

/** One failed run as the console observed it. */
export interface ConsoleSyncFailure {
  readonly failureId: string;
  readonly slug: string;
  readonly title: string;
  readonly startedAtIso: string;
  readonly tookMs: number;
  readonly why: string;
}

/** A failed run the store refused, as its fallback file holds it. */
export interface ConsoleSyncAppendFailure {
  readonly failure: ConsoleSyncFailure;
  /** What the store said when it refused the row. */
  readonly appendError: string;
}

/** The console sync failure ledger as read: every row that decoded, in `seq` order, and how many did not. */
export interface ConsoleSyncLedger {
  readonly failures: readonly ConsoleSyncFailure[];
  /** Lines that did not decode — counted, never fatal, so one damaged line cannot hide every later failure. */
  readonly damaged: number;
}

/** The fallback file as read: each failure the store refused, in the order written, and the file it was read from. */
export interface ConsoleSyncAppendFailureLedger {
  readonly failures: readonly ConsoleSyncAppendFailure[];
  readonly damaged: number;
  readonly path: string;
}

/** The one door every reader of the console sync failure ledger goes through. */
export interface ConsoleSyncFailurePort {
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<ConsoleSyncLedger, ConsoleSyncFailureStoreError>>;
}

/** The ledger's failure factories, in this domain's union. */
export const CONSOLE_SYNC_FAILURE_LEDGER_ERRORS: LedgerErrorFactories<ConsoleSyncFailureStoreError> = {
  alreadyAppended: ({ uniqueKey }) =>
    ConsoleSyncFailureStoreErrors.lineRefused({ detail: `key ${uniqueKey} is taken` }),
  importUnreadable: ConsoleSyncFailureStoreErrors.importUnreadable,
  lineInvalid: ConsoleSyncFailureStoreErrors.lineRefused,
  storeUnavailable: ConsoleSyncFailureStoreErrors.storeUnavailable,
};

/** The ledger is one stream: the console inserts into the column's default, the import into `''` too. */
const STREAM = "";

/** Lines per page the ledger is read in. */
const PAGE_LINES = 1000;

/**
 * The port over whichever ledger it is handed — production's or a unit test's in-memory one.
 *
 * @param ledger the `console-sync-failures` ledger
 * @returns the port
 */
export function consoleSyncFailurePortOver({
  ledger,
}: {
  ledger: LedgerOperations<ConsoleSyncFailureStoreError>;
}): ConsoleSyncFailurePort {
  return {
    read: async ({ home }) => {
      const failures: ConsoleSyncFailure[] = [];
      let damaged = 0;
      const read = await forEachLedgerPage({
        home,
        ledger,
        pageSize: PAGE_LINES,
        stream: STREAM,
        visit: (page) => {
          for (const stored of page) {
            const text = ledgerLineText({ line: stored.line });
            const value = text === undefined ? undefined : parsedOrUndefined({ line: text });
            // Only a retired file's first line can be the header; one anywhere else is a damaged row.
            if (stored.importLineNumber === 1 && isHeader({ value })) {
              continue;
            }
            const row = decodeFailure({ value });
            if (row === undefined) {
              damaged += 1;
            } else {
              failures.push(row);
            }
          }
        },
      });
      return read.map(() => ({ damaged, failures }));
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port the monitor pass is handed
 */
export function consoleSyncFailurePort(): ConsoleSyncFailurePort {
  return consoleSyncFailurePortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        errors: CONSOLE_SYNC_FAILURE_LEDGER_ERRORS,
        importFiles: consoleSyncFailureImportFiles,
        ledger: "console-sync-failures",
      }),
    }),
  });
}

/**
 * Read every console sync failure in `seq` order. An empty ledger is no failures. A line that does not decode is
 * COUNTED rather than failing the read: nothing trims this ledger, so a read that one bad line could fail would stay
 * failed for good and keep every later failure off a card. A store that will not answer is the refusal, never "none".
 *
 * @param consoleSyncFailures the ledger's port
 * @param home the Slopweaver home
 * @returns the decoded rows with the damaged count, or the refusal
 */
export async function readConsoleSyncFailures({
  consoleSyncFailures,
  home,
}: {
  consoleSyncFailures: ConsoleSyncFailurePort;
  home: string;
}): Promise<Result<ConsoleSyncLedger, ConsoleSyncFailureStoreError>> {
  return consoleSyncFailures.read({ home });
}

/**
 * Read every failure the store refused, from the fallback file at the home root, by the same contract as
 * {@link readConsoleSyncFailures}: absent is none, a damaged line is counted, an unreadable file fails.
 *
 * @returns the decoded rows with the damaged count, or why the fallback could not be read
 */
export function readConsoleSyncAppendFailures({ home }: { home: string }): Result<ConsoleSyncAppendFailureLedger> {
  const path = stateHomePaths({ home }).consoleSyncFailureAppendFailuresJsonl;
  if (!existsSync(path)) {
    return ok({ damaged: 0, failures: [], path });
  }
  const failures: ConsoleSyncAppendFailure[] = [];
  let damaged = 0;
  try {
    readJsonlLines({
      onLine: ({ byteOffset, line }) => {
        if (line === "") {
          return;
        }
        const value = parsedOrUndefined({ line });
        // Only the first line can be the header an older console wrote; one anywhere else is a damaged row.
        if (byteOffset === 0 && isHeader({ value })) {
          return;
        }
        const row = decodeAppendFailure({ value });
        if (row === undefined) {
          damaged += 1;
          return;
        }
        failures.push(row);
      },
      path,
      strictUtf8: true,
    });
  } catch (cause) {
    return err([
      `the console sync failure fallback ledger at ${path} could not be read: ${errorMessage({ error: cause })}`,
    ]);
  }
  return ok({ damaged, failures, path });
}

/**
 * Whether a parsed first line is the generation header an older console wrote: an object whose only key is
 * `generation`, holding a lowercase UUID as `crypto.randomUUID` spells it. Anything else is read as a row, and counted
 * as damage when it is not one.
 */
function isHeader({ value }: { value: unknown }): boolean {
  return (
    isRecord(value) &&
    Object.keys(value).length === 1 &&
    typeof value["generation"] === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value["generation"])
  );
}

/** One line parsed as JSON, or `undefined` when it is not JSON — which no decoder accepts. */
function parsedOrUndefined({ line }: { line: string }): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** One fallback row, or `undefined` when it is malformed. Fields an older console recorded beside these are ignored. */
function decodeAppendFailure({ value }: { value: unknown }): ConsoleSyncAppendFailure | undefined {
  if (!isRecord(value) || !isNonemptyString(value["appendError"])) {
    return undefined;
  }
  const failure = decodeFailure({ value: value["failure"] });
  if (failure === undefined) {
    return undefined;
  }
  return { appendError: value["appendError"], failure };
}

/** One failure row, or `undefined` when it is malformed. Fields an older console recorded beside these are ignored. */
function decodeFailure({ value }: { value: unknown }): ConsoleSyncFailure | undefined {
  if (
    !isRecord(value) ||
    !isLedgerId(value["failureId"]) ||
    !isNonemptyString(value["slug"]) ||
    !isNonemptyString(value["title"]) ||
    !isIsoInstant(value["startedAtIso"]) ||
    typeof value["tookMs"] !== "number" ||
    !Number.isFinite(value["tookMs"]) ||
    value["tookMs"] < 0 ||
    !isNonemptyString(value["why"])
  ) {
    return undefined;
  }
  return {
    failureId: value["failureId"],
    slug: value["slug"],
    startedAtIso: value["startedAtIso"],
    title: value["title"],
    tookMs: value["tookMs"],
    why: value["why"],
  };
}

/** Whether a stored value is non-empty text. */
function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Whether a stored value is the exact ISO spelling written by `Date.toISOString`. */
function isIsoInstant(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const epochMs = Date.parse(value);
  return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value;
}

/**
 * Whether a failure id is safe as the monitor subject key: the hand-step id shape (`../hand/step.ts`) and short enough
 * that `mon-console-sync-<id>.<n>` stays inside its 60-character cap. Anything else reads loud, never as a card the
 * register would refuse in silence.
 */
function isLedgerId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 36 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value);
}
