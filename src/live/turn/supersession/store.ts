/**
 * The supersession journal's row decoder: one line as a row, or the text of a whole log as rows.
 *
 * The journal itself is the `slack-supersessions` ledger (`./port.ts`); this module is what both its reader and a
 * test's own literal text decode through, so the two cannot disagree about what a valid row is.
 *
 * A line that will not parse is skipped by the reader's tolerance and REPORTED, because the log outlives every version
 * of this program that wrote to it and one unreadable row must not make an audit of the rest impossible. The two halves
 * of that tolerance are reported SEPARATELY — the rows that parsed, and the line numbers that did not — because an AUDIT
 * can proceed past a bad line and `./atMostOnce.ts` cannot: a row it cannot read is a row that might have named the pair
 * it is asking about.
 */
import { isRecord } from "../../../lib/parsers.js";
import type { SupersessionEvent, SupersessionIntent, SupersessionResult } from "./journal.js";

/**
 * Whether a line carries nothing a row could have been, by JSON's OWN definition of whitespace.
 *
 * `String.prototype.trim` is the wrong test. It strips every Unicode space, so a line of one vertical tab reads as blank
 * while `JSON.parse` rejects it — a byte that is not a row and not nothing, skipped silently, which is exactly the "we
 * cannot tell" `./atMostOnce.ts` must see. JSON allows four whitespace bytes and this is that list, not a subset chosen
 * for convenience.
 *
 * @param line one line of the journal
 * @returns true when the line is only JSON whitespace
 */
export function isBlankLine({ line }: { line: string }): boolean {
  for (const character of line) {
    if (character !== " " && character !== "\t" && character !== "\n" && character !== "\r") {
      return false;
    }
  }
  return true;
}

/** Whether a decoded line is a well-formed intent row. */
function isIntent(value: unknown): value is SupersessionIntent {
  return (
    isRecord(value) &&
    value["kind"] === "supersession-intended" &&
    typeof value["turnId"] === "string" &&
    typeof value["channel"] === "string" &&
    typeof value["threadTs"] === "string" &&
    typeof value["answerTs"] === "string" &&
    typeof value["targetTs"] === "string" &&
    typeof value["supersededTurnId"] === "string" &&
    typeof value["reason"] === "string"
  );
}

/** Whether an OPTIONAL field is either absent or the string its type says it is. */
function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/**
 * Whether a decoded line is a well-formed result row, including its closed `outcome` vocabulary.
 *
 * The two OPTIONAL fields are checked as carefully as the required ones: a row carrying `code: 42` and
 * `detail: { broken: true }` has every required field right, so a looser reader would call it well-formed and the guard
 * that asks this log whether a delete was already attempted would treat the whole journal as trustworthy. A row whose
 * declared type is a lie is a row this build cannot read, and that is the answer `./atMostOnce.ts` needs to hear.
 */
function isSettled(value: unknown): value is SupersessionResult {
  if (!isRecord(value)) {
    return false;
  }
  const outcome = value["outcome"];
  return (
    value["kind"] === "supersession-settled" &&
    typeof value["turnId"] === "string" &&
    typeof value["targetTs"] === "string" &&
    isOptionalString(value["code"]) &&
    isOptionalString(value["detail"]) &&
    (outcome === "deleted" || outcome === "already-gone" || outcome === "refused" || outcome === "unconfirmed")
  );
}

/**
 * One journal line as a row, or `undefined` when it is not one this build can read.
 *
 * @param line one line of the journal
 * @returns the row, or undefined
 */
export function parseSupersessionLine({ line }: { line: string }): SupersessionEvent | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || typeof parsed["tsIso"] !== "string" || parsed["schemaVersion"] !== 1) {
    return undefined;
  }
  if (isIntent(parsed) || isSettled(parsed)) {
    return parsed;
  }
  return undefined;
}

/**
 * Parse the journal's text into rows, in file order — tolerant of a malformed line, the same posture the completion log
 * and the door ledger take.
 *
 * @param text the raw log contents
 * @returns the parsed rows and the 1-indexed line numbers that could not be read
 */
export function parseSupersessionLog({ text }: { text: string }): {
  readonly events: readonly SupersessionEvent[];
  readonly unreadable: readonly number[];
} {
  const events: SupersessionEvent[] = [];
  const unreadable: number[] = [];
  text.split("\n").forEach((line, index) => {
    if (isBlankLine({ line })) {
      return;
    }
    const row = parseSupersessionLine({ line });
    if (row === undefined) {
      unreadable.push(index + 1);
      return;
    }
    events.push(row);
  });
  return { events, unreadable };
}
