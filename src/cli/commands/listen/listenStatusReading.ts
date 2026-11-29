/**
 * The pure half of `listen status --json [--record-reading <by>]`: which output the caller asked for, the exit the
 * verdict earns, and the one serialisation that is printed and, when asked, appended to the readings ledger as
 * `listen status` — the reading the Fleet page's health line reads with `reading last --producer "listen status"`.
 *
 * Two actors record it: the supervisor tick, which ledgers the child's stdout itself, and the Fleet page's opening
 * refresh, whose sync row runs `--json --record-reading sync-now` (`site/lib/syncVerbs.ts`). The verb reads the
 * listener's records on disk and the loop's checkout, never a provider, which is why the page may take it.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { PrintedReadingOutput } from "../../../readings/printedReading.js";
import { EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../exitCodes.js";
import type { ParsedFlags } from "../../parseFlags.js";
import { selfRecordedOutputOf } from "../../selfRecordedExit.js";

/** The producer the reading files under — the verb words `reading last --producer "listen status"` reads. */
const LISTEN_STATUS_PRODUCER = "listen status";

/** The refusal of `--record-reading` without `--json`, printed before anything is read. */
export const LISTEN_STATUS_RECORD_NEEDS_JSON = "--record-reading records the JSON status document, so it needs --json";

/** What one `listen status` invocation asked to print, and who takes the reading when one is recorded. */
export interface ListenStatusMode {
  readonly asJson: boolean;
  /** The `--record-reading` value, or `undefined` when the flag was absent. */
  readonly recordReadingBy: string | undefined;
}

/**
 * Read the output mode off the parsed flags, refusing `--record-reading` without `--json` before anything is read.
 *
 * @param values the parsed flag values
 * @returns the mode, or the one refusal
 */
export function listenStatusModeOf({ values }: { values: ParsedFlags["values"] }): Result<ListenStatusMode> {
  const asJson = values["json"] === true;
  const flag = values["record-reading"];
  let recordReadingBy: string | undefined;
  if (typeof flag === "string") {
    recordReadingBy = flag;
  }
  if (recordReadingBy !== undefined && !asJson) {
    return err([LISTEN_STATUS_RECORD_NEEDS_JSON]);
  }
  return ok({ asJson, recordReadingBy });
}

/**
 * The exit the verdict earns when nothing is recorded: 3 for a DOWN listener or a STALE loop, else 0 — so
 * `listen status || <act>` keeps working.
 *
 * @param down whether the liveness verdict is one of the down states
 * @param stale whether the loop's freshness grades stale
 * @returns the exit code
 */
export function listenStatusVerdictExit({ down, stale }: { down: boolean; stale: boolean }): number {
  if (down || stale) {
    return EXIT_EXPECTED_EMPTY;
  }
  return EXIT_OK;
}

/**
 * The `--json` document's text and, under `--record-reading`, its append — one serialisation for both.
 *
 * @param document the supervisor's whole report, freshness and problems included
 * @param recordReadingBy who takes the reading, or `undefined` for a plain print
 * @param home the state home the document was read under, where it is recorded too
 * @param nowMs the instant the verdict was taken, which is when the document was true
 * @param recordedAtIso the append instant
 * @returns the text to print and the append, if any
 */
export function listenStatusJsonOutputOf({
  document,
  recordReadingBy,
  home,
  nowMs,
  recordedAtIso,
}: {
  document: unknown;
  recordReadingBy: string | undefined;
  home: string;
  nowMs: number;
  recordedAtIso: string;
}): PrintedReadingOutput {
  return selfRecordedOutputOf({
    by: recordReadingBy,
    document,
    home,
    observedAtIso: new Date(nowMs).toISOString(),
    producer: LISTEN_STATUS_PRODUCER,
    recordedAtIso,
  });
}
