/**
 * THE OWNER'S SNOOZES, REMEMBERED — the record each snooze press becomes, outliving the marker that carried it.
 *
 * A `snooze-<choice>` marker is consumed by the first reconcile that reads it (`./reconcile.ts`), the same way a
 * `later` is, and like a `later` it writes no register row: a snooze says nothing about whether the step happened.
 * What it does say is WHEN to come back, so the reconcile records `{ id, choice, pressedIso, untilIso }` in the
 * `hand-snoozes` store row (`./snoozeStorePort.ts`) before it removes the marker. Every reader that decides whether to
 * put the step in front of the owner asks that store: `noteStanding` (`./note/standing.ts`), `hand push`, `hand list`, and
 * `hand wake`, which raises the note once the instant passes and forgets the record. A raise of the step's note forgets
 * it too, and a reconcile drops every record whose step is no longer open.
 *
 * This module holds the record's shape and checks, {@link recordSnooze}'s two-register order, and the read of the
 * retired `hand-steps/snoozes/<id>.json` directory, which only the store's one-time import calls.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { errorMessage } from "../lib/errorMessage.js";
import { isRecord } from "../lib/parsers.js";
import { err, ok, type Result } from "../lib/result.js";
import { safeJsonParse } from "../lib/safeJson.js";
import { stateHomePaths } from "../stateHome.js";

import { type HandStepError, HandStepErrors } from "./errors.js";
import { handSubjectId } from "./push/select.js";
import { isSnoozeChoice, SNOOZE_MARKER_SUFFIXES, type SnoozeChoice } from "./snooze.js";
import type { HandStatePorts } from "./statePorts.js";

const SUFFIX = ".json";

/** One snooze the owner pressed, as the store keeps it. */
export interface SnoozeRecord {
  /** The step snoozed. */
  readonly id: string;
  /** Which answer the owner pressed. */
  readonly choice: SnoozeChoice;
  /** When the owner pressed it, ISO 8601. */
  readonly pressedIso: string;
  /** When the note comes back, ISO 8601. */
  readonly untilIso: string;
}

/** Every record the store reads whole, and the entries that would not. */
export interface SnoozeRead {
  readonly records: readonly SnoozeRecord[];
  readonly problems: readonly HandStepError[];
  /** The step id of every entry that would not read — a reader holds each one down, unknown. */
  readonly unreadable: readonly string[];
}

/**
 * Keep one snooze, replacing any earlier one on the same step — the owner's latest answer is the one that stands — and
 * depart the step from the push lane's memory at the press, so its return is an arrival even when no push pass ran
 * while it slept (`./push/ledgerStore.ts`'s `depart`). The departure goes FIRST: a record standing with no departure
 * behind it would wake into a memory still saying "already told", so its return would never arrive, while a departure
 * with no record is only a step the next pass pushes again. Two registers, two compare-and-sets, neither retried: a
 * failed second one leaves the press's marker for the caller to keep, so the next pass may repeat a banner and never
 * omits the returning step. Both halves are idempotent, so a caller that fails part-way retries the whole call: the
 * reconcile keeps the marker, and `hand snooze` refuses before writing one.
 *
 * @param home the state home
 * @param record the snooze to keep
 * @param ports the push lane's memory and the snooze store
 * @returns nothing on success, or the failure to write either half
 */
export async function recordSnooze({
  home,
  record,
  ports,
}: {
  home: string;
  record: SnoozeRecord;
  ports: Pick<HandStatePorts, "pushLedger" | "snoozes">;
}): Promise<Result<void, HandStepError>> {
  const departed = await ports.pushLedger.depart({
    atIso: record.pressedIso,
    home,
    subjectId: handSubjectId({ id: record.id }),
  });
  if (departed.isErr()) {
    return err(departed.error);
  }
  return ports.snoozes.record({ home, record });
}

/**
 * Whether a snooze press is waiting on disk that no record holds yet — a `snooze-<choice>` marker a store
 * failure kept. The press stands from the moment the owner made it, so a reader that leaves a snoozed step out asks
 * this beside the store.
 *
 * The caller resolves the marker directory (`./note/notePaths.ts` `handNoteDismissDir`) and decides what an
 * unavailable one means, so a refusal there is never read as "no press waiting".
 *
 * @param markerDir the home's resolved note marker directory
 * @param id the step's id
 * @returns true while such a marker stands
 */
export function snoozePending({ markerDir, id }: { markerDir: string; id: string }): boolean {
  return SNOOZE_MARKER_SUFFIXES.some((suffix) => existsSync(join(markerDir, `${id}.${suffix}`)));
}

/**
 * Every snooze the retired `hand-steps/snoozes` directory holds — read only by the `hand-snoozes` store row's one-time
 * import (`./snoozeStorePort.ts`), which refuses on a directory that will not list. An absent directory is none; a file
 * that will not read is a problem named, carried into the row as an unreadable entry that still holds its step down.
 *
 * @param home the state home
 * @returns the records that read, and each failure met
 */
export function readSnoozes({ home }: { home: string }): SnoozeRead {
  const dir = stateHomePaths({ home }).handSnoozesDir;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error: unknown) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return { problems: [], records: [], unreadable: [] };
    }
    return {
      problems: [HandStepErrors.snoozeStore({ cause: errorMessage({ error }), path: dir })],
      records: [],
      unreadable: [],
    };
  }
  const records: SnoozeRecord[] = [];
  const problems: HandStepError[] = [];
  const unreadable: string[] = [];
  for (const name of names.filter((entry) => entry.endsWith(SUFFIX)).toSorted()) {
    const path = join(dir, name);
    const read = readSnoozeFile({ path });
    if (read.isErr()) {
      problems.push(read.error);
      unreadable.push(name.slice(0, -SUFFIX.length));
      continue;
    }
    records.push(read.value);
  }
  return { problems, records, unreadable };
}

/**
 * The records still holding a step off the owner's screen at one instant, by step id.
 *
 * @param records what the store read
 * @param nowIso the instant judged
 * @returns each active snooze, keyed by its step
 */
export function activeSnoozes({
  records,
  nowIso,
}: {
  records: readonly SnoozeRecord[];
  nowIso: string;
}): ReadonlyMap<string, SnoozeRecord> {
  const now = Date.parse(nowIso);
  return new Map(records.filter((record) => now < Date.parse(record.untilIso)).map((record) => [record.id, record]));
}

/**
 * Read and check one record file. Every field must be present and well-formed; a torn or hand-edited file is
 * refused with the path, never guessed at.
 *
 * @param path the record file
 * @returns the record, or why it would not read
 */
function readSnoozeFile({ path }: { path: string }): Result<SnoozeRecord, HandStepError> {
  let parsed: unknown;
  try {
    parsed = safeJsonParse({ label: "hand snooze record", text: readFileSync(path, "utf8") });
  } catch (error: unknown) {
    return err(HandStepErrors.snoozeStore({ cause: errorMessage({ error }), path }));
  }
  return snoozeRecordOf({ key: basename(path).slice(0, -SUFFIX.length), path, value: parsed });
}

/**
 * Check one snooze record — a retired file's, or an entry of the `hand-snoozes` store row (`./snoozeStorePort.ts`).
 *
 * @param value the parsed record
 * @param key the step id the record is filed under: its file's name, or its entry's key
 * @param path where the record sits, named in a refusal
 * @returns the record, or why it would not read
 */
export function snoozeRecordOf({
  value,
  key,
  path,
}: {
  value: unknown;
  key: string;
  path: string;
}): Result<SnoozeRecord, HandStepError> {
  if (!isRecord(value)) {
    return err(HandStepErrors.snoozeStore({ cause: "the record is not an object", path }));
  }
  const { id, choice, pressedIso, untilIso } = value;
  if (typeof id !== "string" || id.length === 0) {
    return err(HandStepErrors.snoozeStore({ cause: "the record names no step id", path }));
  }
  // The key is what every reader looks a step up by, so a record naming another step is refused rather than waking
  // that one and leaving this one held down.
  if (key !== id) {
    return err(
      HandStepErrors.snoozeStore({ cause: `the record names step "${id}", not the one its file is for`, path }),
    );
  }
  if (typeof choice !== "string" || !isSnoozeChoice(choice)) {
    return err(HandStepErrors.snoozeStore({ cause: `"${String(choice)}" is not a snooze choice`, path }));
  }
  if (typeof pressedIso !== "string" || Number.isNaN(Date.parse(pressedIso))) {
    return err(HandStepErrors.snoozeStore({ cause: "the record's press instant is not a date", path }));
  }
  if (typeof untilIso !== "string" || Number.isNaN(Date.parse(untilIso))) {
    return err(HandStepErrors.snoozeStore({ cause: "the record's wake instant is not a date", path }));
  }
  return ok({ choice, id, pressedIso, untilIso });
}
