/**
 * The push lane's row — what was outstanding the last time it looked, so nothing is ever pushed twice — and the read of
 * the retired `hand-steps/pushed.jsonl` it was once appended to.
 *
 * The lane's memory is the `hand-push-state` store row (`./ledgerStore.ts`), which holds the last row a pass recorded.
 * The file below is read by nothing but that row's one-time import: an append-only log, read only for its LAST row.
 *
 * Recording a departure matters as much as recording an arrival, and it is the half that is easy to miss: if
 * only sends were recorded, a step the owner cleared would stay in the "already pushed" set forever, and the same
 * step posted again next week would arrive silently.
 */
import { statSync } from "node:fs";

import { readJsonlLines } from "../../corpus/corpusStore.js";
import { errorMessage } from "../../lib/errorMessage.js";
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { stateHomePaths } from "../../stateHome.js";
import { type HandStepError, HandStepErrors } from "../errors.js";

/** One recorded pass of the lane. */
export interface PushLedgerRow {
  /** Every subject id outstanding at that instant — the set the NEXT pass is judged against. */
  readonly outstanding: readonly string[];
  /** Whether a banner actually went out, so a reader can tell a send from a bookkeeping row. */
  readonly sent: boolean;
  readonly atIso: string;
}

/**
 * The last row the retired ledger file holds — what the `hand-push-state` store row imports once (`./ledgerStore.ts`).
 * A malformed line anywhere refuses the whole read: importing it as empty would re-push everything the owner was
 * already told about.
 *
 * @param home the state home
 * @returns the last row, undefined when the file is absent or holds none, or the failure
 */
export function readLastPushRow({ home }: { home: string }): Result<PushLedgerRow | undefined, HandStepError> {
  const path = stateHomePaths({ home }).handPushedJsonl;
  try {
    statSync(path);
  } catch (error: unknown) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return ok(undefined);
    }
    return err(HandStepErrors.storeUnreadable({ cause: errorMessage({ error }), path }));
  }
  let last: PushLedgerRow | undefined;
  let corrupt: HandStepError | undefined;
  try {
    readJsonlLines({
      onLine: ({ line, index }) => {
        if (corrupt !== undefined || line.trim().length === 0) {
          return;
        }
        const row = parsePushRow({ line, lineNumber: index + 1 });
        if (row.isErr()) {
          corrupt = row.error;
          return;
        }
        last = row.value;
      },
      path,
    });
  } catch (cause) {
    return err(HandStepErrors.storeUnreadable({ cause: errorMessage({ error: cause }), path }));
  }
  if (corrupt !== undefined) {
    return err(corrupt);
  }
  return ok(last);
}

/**
 * Parse one ledger line.
 *
 * @param line the raw line
 * @param lineNumber which line it was, for the refusal
 * @returns the row, or why the line is not one
 */
export function parsePushRow({
  line,
  lineNumber,
}: {
  line: string;
  lineNumber: number;
}): Result<PushLedgerRow, HandStepError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return err(HandStepErrors.corruptRow({ lineNumber, why: "it is not JSON" }));
  }
  return pushRowOf({ refuse: ({ why }) => HandStepErrors.corruptRow({ lineNumber, why }), value: parsed });
}

/**
 * Check one parsed push row — a ledger line's, or the `hand-push-state` store row's `last`.
 *
 * @param value the parsed row
 * @param refuse the failure a malformed row is, built by whichever reader holds it
 * @returns the row, or why it is not one
 */
export function pushRowOf({
  value,
  refuse,
}: {
  value: unknown;
  refuse: (request: { readonly why: string }) => HandStepError;
}): Result<PushLedgerRow, HandStepError> {
  if (!isRecord(value)) {
    return err(refuse({ why: "it is not a JSON object" }));
  }
  const outstanding = value["outstanding"];
  const atIso = value["atIso"];
  const sent = value["sent"];
  if (!Array.isArray(outstanding) || typeof atIso !== "string" || typeof sent !== "boolean") {
    return err(refuse({ why: "a push row carries an `outstanding` array, an `atIso` string and a `sent` boolean" }));
  }
  const ids = outstanding.filter((id): id is string => typeof id === "string");
  if (ids.length !== outstanding.length) {
    return err(refuse({ why: "a push row's `outstanding` holds only strings" }));
  }
  return ok({ atIso, outstanding: ids, sent });
}
