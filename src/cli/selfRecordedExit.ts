/**
 * What a DIAGNOSTIC verb exits with once it has printed its `--json` document under `--record-reading <by>`.
 *
 * `listen status` exits 3 on a DOWN or STALE listener and `handover reconcile` exits 1 on a finding: each is the
 * verb working, and `verb || act` is the idiom both are built for. The console's sync route reads only exit 0 as
 * "the reading was taken" (`site/lib/spawnVerb.ts`, `site/app/api/sync/[verb]/route.ts`), so a recorded DOWN
 * listener exiting 3 there would be reported NOT TAKEN and never re-read, the ledger moved and the page still
 * showing the old one. So a run that RECORDED its document exits 0 — the finding travels in the document, which is
 * what the page reads — a run that recorded nothing keeps its diagnostic exit, and a refused append exits 1 whatever
 * the verdict was, because a clean exit then would claim a reading that is not in the ledger.
 *
 * `machine capacity` keeps its own `exitAfterRecording` (`./commands/machine/capacityReading.ts`), whose finding exit
 * survives a recorded append on purpose: the supervisor's step-8 read branches on it, and the console never runs it.
 */
import type { Result } from "#lib/result.js";

import type { ReadingsError } from "../readings/errors.js";
import {
  type PrintedReadingAppend,
  type PrintedReadingOutput,
  printedReadingOutputOf,
} from "../readings/printedReading.js";
import type { ReadingReceipt } from "../readings/types.js";
import { EXIT_ERROR, EXIT_OK } from "./exitCodes.js";

/**
 * What a diagnostic verb prints under `--json`, and the append when `--record-reading` asked for one. A run that
 * records nothing prints with the plain `JSON.stringify` it always did, so its output and exit stay what they were
 * before the flag existed; only a recording run takes the bounded serialiser (`printedReadingOutputOf`), whose text is
 * what the ledger holds.
 *
 * @param by the flag's value — `sync-now` from the console — or `undefined` when the flag was absent
 * @param document the value the verb prints as JSON, a bounded `--json` report
 * @param home the state home the document was read under, where it is recorded too
 * @param observedAtIso the document's own observation instant
 * @param producer the verb words the reading files under, as `reading last --producer` reads them
 * @param recordedAtIso the append instant
 * @returns the text to print and the append, if any
 */
export function selfRecordedOutputOf({
  by,
  document,
  home,
  observedAtIso,
  producer,
  recordedAtIso,
}: {
  by: string | undefined;
  document: unknown;
  home: string;
  observedAtIso: string;
  producer: string;
  recordedAtIso: string;
}): PrintedReadingOutput {
  if (by === undefined) {
    return { append: undefined, text: JSON.stringify(document) };
  }
  return printedReadingOutputOf({ by, document, home, observedAtIso, producer, recordedAtIso });
}

/**
 * Append the reading the print already carried, when one was asked for, and say what the run exits with.
 *
 * @param append the append the print built, or `undefined` when `--record-reading` was absent
 * @param verdictExit what the verb exits with when it records nothing — its diagnostic exit
 * @param recordReading the ledger append
 * @param onRefused told the ledger's refusal, so the shell can say the reading was not recorded
 * @returns `verdictExit` with no append, `EXIT_OK` once the append was recorded, `EXIT_ERROR` when it was refused
 */
export function selfRecordedExit({
  append,
  verdictExit,
  recordReading,
  onRefused,
}: {
  append: PrintedReadingAppend | undefined;
  verdictExit: number;
  recordReading: (input: PrintedReadingAppend) => Result<ReadingReceipt, ReadingsError>;
  onRefused: (error: ReadingsError) => void;
}): number {
  if (append === undefined) {
    return verdictExit;
  }
  const recorded = recordReading(append);
  if (recorded.isErr()) {
    onRefused(recorded.error);
    return EXIT_ERROR;
  }
  return EXIT_OK;
}
