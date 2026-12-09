/**
 * The console's half of the console sync failure ledger: one row per refresh the console started that failed, in the
 * store's `console-sync-failures` ledger, which `src/live/consoleSyncFailureStore.ts` reads for the
 * `console-sync-failed` monitor.
 *
 * Written here rather than by spawning a verb to record it, because the failure being recorded can be a verb that
 * would not start at all. `site/` never imports `src/`, so the row shapes are restated, and
 * `src/__tests__/unit/live/consoleSyncFailureAppendMirror.test.ts` holds the rows and the fallback's path and mode
 * equal to what the reader accepts.
 *
 * When the store refuses the row — none selected, one off this machine, or one that will not answer — the row goes to
 * a fallback FILE at the home root with the error the store refused it with, so the failed run still reaches the
 * monitor rather than only the browser tab that pressed. That file is the record that the store refused, never a read
 * fallback for the store: the monitor reads both, and orders the two by the instant each row carries.
 */
import { closeSync, fchmodSync, fstatSync, fsyncSync, mkdirSync, openSync, readSync, writeSync } from "node:fs";
import { dirname } from "node:path";

import type { Result } from "neverthrow";

import { consoleHomePaths } from "./consoleHome";

/** One failed run as the console observed it — the reader's `ConsoleSyncFailure`, restated. */
export interface ConsoleSyncFailure {
  readonly failureId: string;
  readonly slug: string;
  readonly title: string;
  readonly startedAtIso: string;
  readonly tookMs: number;
  readonly why: string;
}

/** A failed run the store refused, as the fallback holds it — the reader's `ConsoleSyncAppendFailure`, restated. */
export interface ConsoleSyncAppendFailure {
  readonly failure: ConsoleSyncFailure;
  /** What the store said when it refused the row. */
  readonly appendError: string;
}

/** The store insert a row goes through: production's `./consoleSyncFailureStore.ts`, or a test's in-memory one. */
export type ConsoleSyncFailureInsert = (request: {
  readonly line: string;
  readonly home?: string;
}) => Promise<Result<null, { readonly message: string }>>;

/**
 * Where a failed run was recorded: the store, the fallback with the store's error, or nowhere with both errors.
 * Every arm but `recorded` carries the sentence the route adds to the browser reply.
 */
export type ConsoleSyncFailureRecord =
  | { readonly kind: "recorded" }
  | { readonly kind: "fallback"; readonly path: string; readonly appendError: string; readonly notice: string }
  | { readonly kind: "lost"; readonly appendError: string; readonly fallbackError: string; readonly notice: string };

/**
 * Record one failed run for the fleet: inserted into the store's ledger, or — when the store refuses it — appended to
 * the fallback file at the home root with the store's error. Never throws: a refusal from both is the `lost` arm,
 * naming both errors for the route to show beside the failure it was recording.
 *
 * @param failure the failed run
 * @param insert the store insert, required from the route so no default store is ever reached by accident
 * @param home the state home, given only by a test that writes into a throwaway one
 * @returns where the row landed, and the sentence for the browser when it was not the store
 */
export async function appendConsoleSyncFailure({
  failure,
  insert,
  home,
}: {
  failure: ConsoleSyncFailure;
  insert: ConsoleSyncFailureInsert;
  home?: string;
}): Promise<ConsoleSyncFailureRecord> {
  const paths = consoleHomePaths(home === undefined ? {} : { home });
  // A run time is wall-clock, so a clock stepped back mid-run would make it negative, which the reader refuses.
  const row: ConsoleSyncFailure = { ...failure, tookMs: Math.max(0, failure.tookMs) };
  let appendError: string;
  try {
    const inserted = await insert({ line: JSON.stringify(row), ...(home === undefined ? {} : { home }) });
    if (inserted.isOk()) {
      return { kind: "recorded" };
    }
    appendError = inserted.error.message;
  } catch (cause: unknown) {
    appendError = messageOf({ cause });
  }
  const fallbackRow: ConsoleSyncAppendFailure = { appendError, failure: row };
  try {
    appendJsonLine({ path: paths.consoleSyncFailureAppendFailures, value: fallbackRow });
  } catch (cause: unknown) {
    const fallbackError = messageOf({ cause });
    return {
      appendError,
      fallbackError,
      kind: "lost",
      notice: `the server could not record this failure for the fleet: the store refused it (${appendError}) and so did the fallback (${fallbackError})`,
    };
  }
  return {
    appendError,
    kind: "fallback",
    notice: `the store refused this failure (${appendError}), so the fleet reads it from ${paths.consoleSyncFailureAppendFailures} instead`,
    path: paths.consoleSyncFailureAppendFailures,
  };
}

/** A thrown value's message, or the value itself as text. */
function messageOf({ cause }: { cause: unknown }): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Append one value as a JSON line, fsync'd, leaving the file owner-only whether it was just created or not. The home
 * directory that already exists keeps its own mode. Throws when the filesystem refuses.
 *
 * The writer cannot make a line the reader refuses: every byte is written, and a file left ending mid-line by an
 * earlier torn write gets a newline first, so that fragment stays one damaged line rather than swallowing this row.
 */
function appendJsonLine({ path, value }: { path: string; value: unknown }): void {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const fd = openSync(path, "a+", 0o600);
  try {
    // The create mode reaches a NEW file only; a file left wider by an earlier writer is narrowed before the row.
    fchmodSync(fd, 0o600);
    writeWhole({ bytes: Buffer.from(`${leadOf({ fd })}${JSON.stringify(value)}\n`), fd });
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  flushDirectory({ dir: dirname(path) });
}

/** What goes before the row in the open file: a newline when the last byte is not one (a torn tail), else nothing. */
function leadOf({ fd }: { fd: number }): string {
  const { size } = fstatSync(fd);
  if (size === 0) {
    return "";
  }
  const last = Buffer.alloc(1);
  readSync(fd, last, 0, 1, size - 1);
  return last[0] === 0x0a ? "" : "\n";
}

/** Write every byte, since one `writeSync` may write fewer than it was given. */
function writeWhole({ bytes, fd }: { bytes: Buffer; fd: number }): void {
  let offset = 0;
  while (offset < bytes.length) {
    offset += writeSync(fd, bytes, offset, bytes.length - offset);
  }
}

/** Flush the directory so a newly created fallback's entry survives a crash, best effort as in `./callLeaseFile.ts`. */
function flushDirectory({ dir }: { dir: string }): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // A directory cannot be flushed on every platform; the row's own bytes are already on the device.
  }
}
