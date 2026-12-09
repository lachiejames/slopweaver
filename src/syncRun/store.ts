/**
 * The sync-run ledger in the store — the `sync-runs` ledger (`ledger_line`, one row per event line, in `seq` order),
 * one stream per run: append one row to a run, read a source's newest runs back, and name the sources that have any.
 *
 * A run's stream is `<source>/<compact start instant>-<runId>` ({@link syncRunStream}), so stream names sort by
 * start within a source and a reader takes the newest few without reading the rest. Every decision about a row is
 * made by a pure function in `./event.ts` or `./fold.ts`; this module only moves lines.
 *
 * ## Imported once
 *
 * The retired per-run files under `live/sync-runs/` are imported by the ledger's first operation, each into the
 * stream its path names (`./syncRunHomeImport.ts`), and never read again.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every failure is a {@link SyncRunStoreError}. Nothing prunes the ledger yet: a run is a few kilobytes and a
 * scheduled source refreshes a handful of times a day. When a rule for retiring old runs exists it belongs here.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  forEachLedgerPage,
  type LedgerErrorFactories,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
  type StoredLedgerLine,
} from "../store/ledgerRegister.js";
import { type SyncRunStoreError, SyncRunStoreErrors } from "./errors.js";
import { parseSyncRunEvent, type SyncRunEvent, syncRunEventLine } from "./event.js";
import { syncRunImportFiles } from "./syncRunHomeImport.js";

/** One run read back. */
export interface StoredSyncRun {
  readonly source: string;
  readonly runId: string;
  /** The run's ledger stream, `<source>/<start stamp>-<runId>`. */
  readonly stream: string;
  readonly events: readonly SyncRunEvent[];
  /** Non-empty lines that did not decode — including a half-written last line, or one that is not UTF-8. */
  readonly malformedLines: number;
}

/** The one door every writer and reader of the sync-run ledger goes through. */
export interface SyncRunPort {
  readonly append: (request: {
    readonly home: string;
    readonly runStream: string;
    readonly event: SyncRunEvent;
  }) => Promise<Result<void, SyncRunStoreError>>;
  /** A source's newest `limit` runs, newest first. */
  readonly recentRuns: (request: {
    readonly home: string;
    readonly source: string;
    readonly limit: number;
  }) => Promise<Result<readonly StoredSyncRun[], SyncRunStoreError>>;
  /** Every source with at least one run, sorted. */
  readonly sources: (request: { readonly home: string }) => Promise<Result<readonly string[], SyncRunStoreError>>;
}

/** The ledger's failure factories, in this domain's union. */
export const SYNC_RUN_LEDGER_ERRORS: LedgerErrorFactories<SyncRunStoreError> = {
  alreadyAppended: ({ uniqueKey }) => SyncRunStoreErrors.lineRefused({ detail: `key ${uniqueKey} is taken` }),
  importUnreadable: SyncRunStoreErrors.importUnreadable,
  lineInvalid: SyncRunStoreErrors.lineRefused,
  storeUnavailable: SyncRunStoreErrors.storeUnavailable,
};

/**
 * How many of a run's newest progress rows a read keeps. The fold reads only the newest two of one phase and the
 * newest instant, and a day-long backfill writes thousands, so the rest are dropped as they stream past.
 */
const KEPT_PROGRESS_ROWS = 64;

/** Lines per page a run is read in: one run is a few kilobytes, a long backfill's a few thousand heartbeats. */
const RUN_PAGE_LINES = 1000;

/**
 * Every stream name {@link SyncRunPort.sources} reads, which is every run: the listing groups every line of the
 * ledger whatever it returns, so the bound is the statement's, not a truncation — about a hundred thousand names
 * before it is reached, at a handful of runs a day per source.
 */
const EVERY_STREAM = 2 ** 31 - 1;

/** The 24-character start stamp and its dash that open every run's name. */
const START_STAMP_LENGTH = "2026-01-01T00-00-00-000Z-".length;

/**
 * A run's stream: its source, then its start instant with the punctuation a name should not carry, then its id —
 * exactly the path a retired run file had under `live/sync-runs/`, minus `.jsonl`.
 *
 * @param source the corpus source the run belongs to
 * @param startedAtIso the run's start instant
 * @returns the stream name
 */
export function syncRunStream({
  source,
  startedAtIso,
  runId,
}: {
  source: string;
  startedAtIso: string;
  runId: string;
}): string {
  return `${source}/${startedAtIso.replace(/[:.]/gu, "-")}-${runId}`;
}

/**
 * Fold one run's lines into its rows, keeping every non-progress row and only the newest progress rows. Pure over
 * the running state it is handed.
 *
 * @param lines one page of the run's lines, in seq order
 * @param into the rows and counts folded so far
 */
function foldRunLines({
  lines,
  into,
}: {
  lines: readonly StoredLedgerLine[];
  into: { events: SyncRunEvent[]; malformedLines: number; progressRows: number };
}): void {
  for (const stored of lines) {
    const text = ledgerLineText({ line: stored.line });
    if (text?.trim().length === 0) {
      continue;
    }
    // A line that is not UTF-8 has no text and counts as malformed, never as its silently repaired text parsing
    // clean, so a corrupt history reads as incomplete.
    const event = text === undefined ? undefined : parseSyncRunEvent({ line: text });
    if (event === undefined) {
      into.malformedLines += 1;
      continue;
    }
    into.events.push(event);
    if (event.type === "progress") {
      into.progressRows += 1;
    }
    if (into.progressRows > KEPT_PROGRESS_ROWS) {
      into.events.splice(
        into.events.findIndex((kept) => kept.type === "progress"),
        1,
      );
      into.progressRows -= 1;
    }
  }
}

/**
 * Read one run's stream back.
 *
 * @param ledger the `sync-runs` ledger
 * @param home the Slopweaver home
 * @param stream the run's stream
 * @returns the run's rows and how many lines would not decode, or the refusal
 */
async function readRun({
  ledger,
  home,
  stream,
}: {
  ledger: LedgerOperations<SyncRunStoreError>;
  home: string;
  stream: string;
}): Promise<Result<StoredSyncRun, SyncRunStoreError>> {
  const into: { events: SyncRunEvent[]; malformedLines: number; progressRows: number } = {
    events: [],
    malformedLines: 0,
    progressRows: 0,
  };
  const read = await forEachLedgerPage({
    home,
    ledger,
    pageSize: RUN_PAGE_LINES,
    stream,
    visit: (page) => {
      foldRunLines({ into, lines: page });
    },
  });
  if (read.isErr()) {
    return err(read.error);
  }
  const slash = stream.indexOf("/");
  return ok({
    events: into.events,
    malformedLines: into.malformedLines,
    runId: stream.slice(slash + 1 + START_STAMP_LENGTH),
    source: stream.slice(0, slash),
    stream,
  });
}

/**
 * The port over whichever ledger it is handed — production's or a unit test's in-memory one.
 *
 * @param ledger the `sync-runs` ledger
 * @returns the port
 */
export function syncRunPortOver({ ledger }: { ledger: LedgerOperations<SyncRunStoreError> }): SyncRunPort {
  return {
    append: async ({ home, runStream, event }) =>
      (await ledger.append({ home, line: syncRunEventLine({ event }), stream: runStream, uniqueKey: undefined })).map(
        () => undefined,
      ),
    recentRuns: async ({ home, source, limit }) => {
      const streams = await ledger.streams({ home, limit, newestFirst: true, prefix: `${source}/` });
      if (streams.isErr()) {
        return err(streams.error);
      }
      const runs: StoredSyncRun[] = [];
      for (const { stream } of streams.value) {
        const run = await readRun({ home, ledger, stream });
        if (run.isErr()) {
          return err(run.error);
        }
        runs.push(run.value);
      }
      return ok(runs);
    },
    sources: async ({ home }) =>
      (await ledger.streams({ home, limit: EVERY_STREAM, newestFirst: false, prefix: "" })).map((streams) =>
        [...new Set(streams.map(({ stream }) => stream.slice(0, stream.indexOf("/"))))].toSorted(),
      ),
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `refresh` and the Automations reader are handed
 */
export function syncRunPort(): SyncRunPort {
  return syncRunPortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        errors: SYNC_RUN_LEDGER_ERRORS,
        importFiles: syncRunImportFiles,
        ledger: "sync-runs",
      }),
    }),
  });
}

/**
 * Read a source's newest runs, newest first. A source never synced reads as no runs, which is a true reading; a
 * store that will not answer is the refusal, because "no runs" would then be a lie.
 *
 * @param syncRuns the ledger's port
 * @param home the Slopweaver home
 * @param source the corpus source
 * @param limit how many of the newest runs to read
 * @returns the runs, newest first, or the refusal
 */
export async function readRecentSyncRuns({
  syncRuns,
  home,
  source,
  limit,
}: {
  syncRuns: SyncRunPort;
  home: string;
  source: string;
  limit: number;
}): Promise<Result<readonly StoredSyncRun[], SyncRunStoreError>> {
  return syncRuns.recentRuns({ home, limit, source });
}
