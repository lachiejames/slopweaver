/**
 * The app's half of bringing a DOWN supervisor back by itself: read what one `slopweaver fleet chair --json` printed
 * (`src/fleet/fleetChairReport.ts`'s `FleetChairReport`, restated here because this package cannot import `src/`),
 * strictly, decide whether this reading starts one Recovery pass, and draw the menu bar's lines. Pure; the timer and
 * the files are `./chairRecoveryShell.ts`, the pass itself `./fleetRecoveryShell.ts`.
 *
 * The owner's ruling: there should pretty much always be a supervisor running, and recovery is automatic
 * and implicit. An Update once quit the app, the app-hosted chair ended with it, and nothing brought it back for
 * 27 hours, because Recovery ran only on a press and the chair watch acts only on a LIVE chair near its plan's bar.
 *
 * **Once per outage, never a loop.** An outage is the down chair's key — the pinned app session, the pinned cmux
 * workspace, or `no-pin` — and every key's attempt is kept until the app reads the chair LIVE again, so no sequence
 * of down readings, however the keys alternate, starts a second pass for one key. Two consecutive down readings with
 * the same key reserve its attempt, so a hand-off or takeover in flight (which reads `booting`) is never raced. A
 * booting, unknown or failed reading resets that streak and keeps every attempt, so a successor that boots and never
 * takes the pin is not pressed for again: the menu bar says what came of the one pass, and a Recovery press stays the
 * owner's. A different key is a different chair — a reseated chair that then dies is one — so it gets its own attempt.
 */
import { err, ok, type Result } from "neverthrow";

import { isRecord } from "./desktopBridge";
import { type RecoveryChair, recoveryChairLines } from "./fleetRecoveryChair";

/** The chair a down reading would replace: `app:<session>`, `cmux:<workspace id>`, or `no-pin`. */
export type FleetChairOutageKey = `app:${string}` | `cmux:${string}` | "no-pin";

/** One `fleet chair` reading. */
export type FleetChairReading =
  | { readonly kind: "live" | "booting" | "unknown"; readonly why: string }
  | { readonly kind: "down"; readonly why: string; readonly outageKey: FleetChairOutageKey };

/** What the app's one attempt for an outage came to. `reserved` is saved BEFORE the pass starts. */
export type ChairRecoveryOutcome = "reserved" | "finished" | "failed";

/** The app's one attempt for an outage. */
export interface ChairRecoveryAttempt {
  readonly atIso: string;
  readonly outcome: ChairRecoveryOutcome;
  /** What the pass came to, in one line. */
  readonly line: string;
}

/** An attempt and the outage it spent. */
export interface ChairRecoveryKeyedAttempt extends ChairRecoveryAttempt {
  readonly key: FleetChairOutageKey;
}

/** The key the chair read down with last, and how many readings in a row. */
export interface ChairRecoveryStreak {
  readonly key: FleetChairOutageKey;
  readonly consecutiveDown: number;
}

/** What the app saves across restarts. */
export interface ChairRecoveryMemory {
  readonly version: 1;
  /** The current down streak; `null` after any reading that is not down. */
  readonly streak: ChairRecoveryStreak | null;
  /** Every attempt since the chair last read live, one per key, the newest last. */
  readonly attempts: readonly ChairRecoveryKeyedAttempt[];
}

/** The memory after one reading, and whether to start the pass now. */
export interface ChairRecoveryStep {
  readonly memory: ChairRecoveryMemory;
  readonly reserve: boolean;
}

/** The memory on a first launch, and after a live reading: no streak, no attempt. */
export const NO_CHAIR_OUTAGE: ChairRecoveryMemory = { attempts: [], streak: null, version: 1 };

/** Down readings in a row, same key, before the app starts a pass: one half-minute grace past the first. */
export const DOWN_READINGS_BEFORE_RECOVERY = 2;

/** The line a reserved attempt carries until the pass comes back. */
export const RESERVED_LINE = "the supervisor read down twice, so the app started a Recovery pass itself";

/** A reserved attempt found at launch: the app stopped while its pass ran. */
export const INTERRUPTED_LINE = "reserved before the app stopped; not retried automatically";

const READING_KINDS: readonly FleetChairReading["kind"][] = ["live", "booting", "down", "unknown"];
const OUTCOMES: readonly ChairRecoveryOutcome[] = ["reserved", "finished", "failed"];

/**
 * Whether a string is an outage key the verb prints.
 *
 * @returns true for `no-pin` or a non-empty `app:` / `cmux:` key
 */
function isOutageKey(value: unknown): value is FleetChairOutageKey {
  if (typeof value !== "string") {
    return false;
  }
  if (value === "no-pin") {
    return true;
  }
  return /^(?:app|cmux):.+$/u.test(value);
}

/**
 * Read what `fleet chair --json` printed strictly: exactly one non-empty line holding a schema-1 document, a down one
 * with its outage key. Anything else refuses the whole reading, so a changed verb starts nothing.
 *
 * @param text everything the verb printed on stdout
 * @returns the reading, or why the output is not one
 */
export function parseFleetChair({ text }: { text: string }): Result<FleetChairReading, string> {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length !== 1) {
    return err(`fleet chair printed ${String(lines.length)} lines, not one`);
  }
  let value: unknown;
  try {
    value = JSON.parse(lines[0]!);
  } catch {
    return err("fleet chair printed no JSON document");
  }
  if (!isRecord(value) || value["schemaVersion"] !== 1) {
    return err("fleet chair printed a document of another schema");
  }
  const kind = READING_KINDS.find((one) => one === value["kind"]);
  const { why, outageKey } = value;
  if (kind === undefined || typeof why !== "string") {
    return err("fleet chair's reading is not the shape this app reads");
  }
  if (kind !== "down") {
    return outageKey === undefined ? ok({ kind, why }) : err("fleet chair keyed a chair that is not down");
  }
  if (!isOutageKey(outageKey)) {
    return err("fleet chair read the chair down without a key this app reads");
  }
  return ok({ kind, outageKey, why });
}

/**
 * Apply one reading: live ends every outage, a down reading counts toward its key's one attempt, anything else
 * breaks the streak and keeps every attempt.
 *
 * @param memory the saved memory
 * @param reading the newest reading, or `undefined` when the read failed
 * @param nowIso the instant a reservation is stamped with
 * @returns the next memory, and whether to start the pass now — the memory already carries the reservation, to be
 *   saved BEFORE the pass starts
 */
export function stepChairRecovery({
  memory,
  reading,
  nowIso,
}: {
  memory: ChairRecoveryMemory;
  reading: FleetChairReading | undefined;
  nowIso: string;
}): ChairRecoveryStep {
  if (reading?.kind === "live") {
    return { memory: NO_CHAIR_OUTAGE, reserve: false };
  }
  if (reading?.kind !== "down") {
    if (memory.streak === null) {
      return { memory, reserve: false };
    }
    return { memory: { ...memory, streak: null }, reserve: false };
  }
  const key = reading.outageKey;
  const consecutiveDown = memory.streak?.key === key ? memory.streak.consecutiveDown + 1 : 1;
  const counted: ChairRecoveryMemory = { ...memory, streak: { consecutiveDown, key } };
  const spent = memory.attempts.some((attempt) => attempt.key === key);
  if (spent || consecutiveDown < DOWN_READINGS_BEFORE_RECOVERY) {
    return { memory: counted, reserve: false };
  }
  const attempt: ChairRecoveryKeyedAttempt = { atIso: nowIso, key, line: RESERVED_LINE, outcome: "reserved" };
  return { memory: { ...counted, attempts: [...memory.attempts, attempt] }, reserve: true };
}

/**
 * The memory with the attempt for one outage replaced, as the newest, or removed when `attempt` is `undefined` — a
 * pass another process held the verb's lock for re-arms the outage rather than spending it. Every other key's attempt
 * is left alone.
 *
 * @param memory the current memory
 * @param key the outage the attempt was reserved for
 * @param attempt what it came to, or `undefined` to re-arm
 * @returns the memory to save
 */
export function withChairRecoveryAttempt({
  memory,
  key,
  attempt,
}: {
  memory: ChairRecoveryMemory;
  key: FleetChairOutageKey;
  attempt: ChairRecoveryAttempt | undefined;
}): ChairRecoveryMemory {
  const others = memory.attempts.filter((one) => one.key !== key);
  return { ...memory, attempts: attempt === undefined ? others : [...others, { ...attempt, key }] };
}

/**
 * The memory as read at launch: a `reserved` attempt means the app stopped while its pass ran, so it reads as failed
 * and is never pressed again automatically.
 *
 * @param memory the memory as saved
 * @param nowIso the instant the app read it
 * @returns the memory to run on
 */
export function settleInterruptedAttempt({
  memory,
  nowIso,
}: {
  memory: ChairRecoveryMemory;
  nowIso: string;
}): ChairRecoveryMemory {
  if (!memory.attempts.some((attempt) => attempt.outcome === "reserved")) {
    return memory;
  }
  return {
    ...memory,
    attempts: memory.attempts.map((attempt) =>
      attempt.outcome === "reserved"
        ? { atIso: nowIso, key: attempt.key, line: INTERRUPTED_LINE, outcome: "failed" }
        : attempt,
    ),
  };
}

/** How the app's one pass for an outage ended, as far as its attempt records it. */
export type ChairRecoveryPassEnd =
  | { readonly kind: "chair"; readonly chair: RecoveryChair }
  | { readonly kind: "already-running" }
  | { readonly kind: "failed"; readonly why: string };

/** The line an outage's attempt carries when a pass was already running as it read down. */
export const ALREADY_RUNNING_LINE = "a Recovery pass was already running, so the app started none of its own";

/**
 * The attempt a finished pass leaves: what it did about the supervisor, failed when it left the chair down, or the
 * reason it produced no result. Either way the outage is spent; the owner's Recovery press is what runs again.
 *
 * @param end how the pass ended
 * @param nowIso the instant it ended
 * @returns the attempt to save
 */
export function attemptAfterPass({ end, nowIso }: { end: ChairRecoveryPassEnd; nowIso: string }): ChairRecoveryAttempt {
  if (end.kind === "already-running") {
    return { atIso: nowIso, line: ALREADY_RUNNING_LINE, outcome: "finished" };
  }
  if (end.kind === "failed") {
    return { atIso: nowIso, line: end.why, outcome: "failed" };
  }
  const line = recoveryChairLines({ chair: end.chair })[0]!;
  return { atIso: nowIso, line, outcome: end.chair.outcome === "not-restarted" ? "failed" : "finished" };
}

/** One saved attempt, or `undefined` when it is not the shape this app writes. */
function attemptOf({ value }: { value: unknown }): ChairRecoveryKeyedAttempt | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const outcome = OUTCOMES.find((one) => one === value["outcome"]);
  const { atIso, key, line } = value;
  if (outcome === undefined || !isOutageKey(key) || typeof atIso !== "string" || typeof line !== "string") {
    return undefined;
  }
  return { atIso, key, line, outcome };
}

/** The saved streak, `null` for none, or `undefined` when it is not the shape this app writes. */
function streakOf({ value }: { value: unknown }): ChairRecoveryStreak | null | undefined {
  if (value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { key, consecutiveDown } = value;
  const wellFormed =
    isOutageKey(key) && typeof consecutiveDown === "number" && Number.isInteger(consecutiveDown) && consecutiveDown > 0;
  if (!wellFormed) {
    return undefined;
  }
  return { consecutiveDown, key };
}

/**
 * Read the saved memory strictly: a file the app cannot read is a reason to start nothing, since an attempt it
 * recorded may be this outage's.
 *
 * @param text the saved file's contents
 * @returns the memory, or why the file is not one
 */
export function decodeChairRecoveryMemory({ text }: { text: string }): Result<ChairRecoveryMemory, string> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return err("the saved chair recovery is not JSON");
  }
  if (!isRecord(value) || value["version"] !== 1) {
    return err("the saved chair recovery is not a version this app writes");
  }
  const streak = streakOf({ value: value["streak"] });
  const saved = value["attempts"];
  const attempts = Array.isArray(saved) ? saved.map((one) => attemptOf({ value: one })) : undefined;
  if (streak === undefined || attempts === undefined || !attempts.every((one) => one !== undefined)) {
    return err("the saved chair recovery is not the shape this app writes");
  }
  return ok({ attempts, streak, version: 1 });
}

/** How each outcome reads in the menu bar. */
const OUTCOME_WORDS: Readonly<Record<ChairRecoveryOutcome, string>> = {
  failed: "Automatic recovery failed",
  finished: "Automatic recovery ran",
  reserved: "Automatic recovery running",
};

/**
 * The menu bar's chair-recovery lines: the newest reading when the chair is not live, the app's newest attempt since
 * the chair was last live, and why the app is starting nothing at all — or none while the chair is live and nothing
 * is wrong.
 *
 * @param memory the current memory
 * @param reading the newest reading, when there is one
 * @param problem why the newest read produced none
 * @param paused why the app starts nothing at all, while its memory cannot be read or written
 * @returns the lines, in menu order
 */
export function chairRecoveryTrayLines({
  memory,
  reading,
  problem,
  paused,
}: {
  memory: ChairRecoveryMemory;
  reading: FleetChairReading | undefined;
  problem: string | undefined;
  paused: string | undefined;
}): readonly string[] {
  const lines: string[] = [];
  if (problem !== undefined) {
    lines.push(`Supervisor: could not be read · ${problem}`);
  } else if (reading !== undefined && reading.kind !== "live") {
    lines.push(`Supervisor ${reading.kind} · ${reading.why}`);
  }
  const attempt = memory.attempts.at(-1);
  if (attempt !== undefined) {
    lines.push(`${OUTCOME_WORDS[attempt.outcome]} · ${attempt.line}`);
  }
  if (paused !== undefined) {
    lines.push(`Automatic recovery paused, nothing started · ${paused}`);
  }
  return lines;
}
