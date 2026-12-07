/**
 * The chair-recovery timer, applied to Electron: read `slopweaver fleet chair --json` every half minute and, when the
 * supervisor has read down twice in a row for the same chair, start ONE Recovery pass for that outage through the
 * same state the owner's press uses (`./fleetRecoveryShell.ts`), so it shows on the Sessions page and in the menu bar
 * as a pressed one does. What a reading means and when it starts a pass is `./chairRecoveryAutomation.ts`.
 *
 * The owner's ruling: there should pretty much always be a supervisor running, and recovery is
 * automatic and implicit. Nothing here starts a model itself. The sessions a pass causes are visible cards in this app
 * the owner can see and stop as they run (`src/fleet/recoveryPass.ts`); rule 2 is unchanged. The attempt is saved to
 * `userData` BEFORE the pass starts and read back before the first reading, so neither a restart nor a successor that
 * never takes the pin starts a second pass for one outage: an attempt that will not save starts nothing, and a saved
 * file that will not read pauses the timer for as long as the app runs. Reads never overlap, and none is taken while
 * the timer's own pass runs.
 */

import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { app } from "electron";
import { errAsync, okAsync, type Result, ResultAsync } from "neverthrow";
import { lastPrintedLine } from "./chairHandOffAutomation";
import {
  attemptAfterPass,
  type ChairRecoveryMemory,
  type ChairRecoveryPassEnd,
  chairRecoveryTrayLines,
  decodeChairRecoveryMemory,
  type FleetChairOutageKey,
  type FleetChairReading,
  NO_CHAIR_OUTAGE,
  settleInterruptedAttempt,
  stepChairRecovery,
  withChairRecoveryAttempt,
} from "./chairRecoveryAutomation";
import type { CheckoutError } from "./errors";
import { readFleetChair } from "./fleetProcess";
import { type AutomaticRecoveryOutcome, pressAutomaticFleetRecovery } from "./fleetRecoveryShell";

/** What the timer reads from, and tells, the rest of the shell: the fleet shell's own host fits it. */
export interface ChairRecoveryHost {
  /** The checkout whose `bin/slopweaver` runs. */
  readonly checkout: () => Result<string, CheckoutError>;
  /** A reading, a failed read or an attempt changed what the menu bar shows. */
  readonly redrawTray: () => void;
}

/** How often the chair is read: a half minute, so two down readings start a pass inside a minute of the chair ending. */
const READ_INTERVAL_MS = 30_000;

let host: ChairRecoveryHost | undefined;
let reading = false;
let recovering = false;
let memory: ChairRecoveryMemory = NO_CHAIR_OUTAGE;
let latest: FleetChairReading | undefined;
let problem: string | undefined;
/** Why the saved memory could not be read at start: the timer starts nothing for as long as the app runs. */
let unreadMemory: string | undefined;
/** Why the newest save failed, until one succeeds. */
let unsavedMemory: string | undefined;

/**
 * The host, once `startChairRecovery` has run.
 *
 * @returns the host
 */
function hostOf(): ChairRecoveryHost {
  if (host === undefined) {
    throw new Error("the chair recovery was used before startChairRecovery");
  }
  return host;
}

/** The saved memory's file, beside the chair watch's own. */
function memoryPath(): string {
  return join(app.getPath("userData"), "chair-recovery.json");
}

/**
 * The menu bar's chair-recovery lines: the supervisor when it is not live, the app's attempt for this outage, and why
 * the timer is paused.
 *
 * @returns the lines, in menu order
 */
export function chairRecoveryTray(): readonly string[] {
  return chairRecoveryTrayLines({ memory, paused: pausedReason(), problem, reading: latest });
}

/**
 * Why the timer starts nothing at all right now, when it does not.
 *
 * @returns the reason, or `undefined` while it may start a pass
 */
function pausedReason(): string | undefined {
  if (unreadMemory !== undefined) {
    return unreadMemory;
  }
  return unsavedMemory;
}

/**
 * Read the saved memory: no outage on a first launch.
 *
 * @returns the memory, no outage when there is no file, or why the file could not be used
 */
function readMemory(): ResultAsync<ChairRecoveryMemory, string> {
  return ResultAsync.fromPromise(
    readFile(memoryPath(), "utf8").then(
      (text): string | undefined => text,
      (cause: unknown) => {
        if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
          return undefined;
        }
        throw cause;
      },
    ),
    (cause) => `the saved chair recovery could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
  ).andThen((text) => {
    if (text === undefined) {
      return okAsync(NO_CHAIR_OUTAGE);
    }
    const decoded = decodeChairRecoveryMemory({ text });
    return decoded.isErr() ? errAsync(decoded.error) : okAsync(decoded.value);
  });
}

/**
 * Save the memory atomically, recording why when it fails.
 *
 * @param next the memory to save
 * @returns whether it is on disk
 */
async function saveMemory({ next }: { next: ChairRecoveryMemory }): Promise<boolean> {
  // One temporary file per write, so two writes can never share one and land each other's bytes.
  const path = memoryPath();
  const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`;
  const saved = await ResultAsync.fromPromise(
    writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8").then(() => rename(temporary, path)),
    (cause) => (cause instanceof Error ? cause.message : String(cause)),
  );
  unsavedMemory = saved.isErr() ? `the chair recovery could not be saved: ${saved.error}` : undefined;
  return saved.isOk();
}

/**
 * What an automatic start's outcome records against its outage: an attempt, `undefined` to re-arm the outage when
 * another pass held the verb's lock, or `"unsaved"` when the reservation never reached disk and nothing started.
 *
 * @param outcome how the start ended
 * @returns the pass's end for the attempt, or what to do instead
 */
function passEndOf({ outcome }: { outcome: AutomaticRecoveryOutcome }): ChairRecoveryPassEnd | "re-arm" | "unsaved" {
  switch (outcome.kind) {
    case "already-running":
      return { kind: "already-running" };
    case "unsaved":
      return "unsaved";
    case "finished":
      return { chair: outcome.result.chair, kind: "chair" };
    case "no-result":
      return outcome.error.code === "RECOVERY_DEFERRED" ? "re-arm" : { kind: "failed", why: outcome.error.message };
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

/**
 * Start the one pass for an outage once its reservation is on disk, then save what it came to and read again.
 *
 * @param key the outage
 * @param reserved the memory carrying the reservation
 * @param before the memory as it stood before this reading, kept when the reservation would not save
 */
async function recover({
  key,
  reserved,
  before,
}: {
  key: FleetChairOutageKey;
  reserved: ChairRecoveryMemory;
  before: ChairRecoveryMemory;
}): Promise<void> {
  recovering = true;
  // Whatever throws below, the timer must read again: a `recovering` left true would end automatic recovery for as
  // long as the app runs.
  try {
    const outcome = await pressAutomaticFleetRecovery({
      reserve: async () => {
        if (!(await saveMemory({ next: reserved }))) {
          return false;
        }
        memory = reserved;
        hostOf().redrawTray();
        return true;
      },
    });
    const end = passEndOf({ outcome });
    if (end === "unsaved") {
      memory = before;
    } else {
      const attempt = end === "re-arm" ? undefined : attemptAfterPass({ end, nowIso: new Date().toISOString() });
      // When the pass started on a reading of its own, the reservation is not on disk yet; save this outage either way.
      const base = outcome.kind === "already-running" ? reserved : memory;
      memory = withChairRecoveryAttempt({ attempt, key, memory: base });
      // The reservation already on disk keeps this outage spent, so a failed save here loses only the words.
      await saveMemory({ next: memory });
    }
  } finally {
    recovering = false;
    hostOf().redrawTray();
    checkChair();
  }
}

/**
 * Read the chair through one checkout, and start the outage's pass when the reading makes it due.
 *
 * @param checkout the checkout whose `bin/slopweaver` runs
 */
async function readChair({ checkout }: { checkout: string }): Promise<void> {
  const ran = await readFleetChair({ checkout });
  reading = false;
  if (ran.isErr()) {
    problem = lastPrintedLine({ text: ran.error });
    latest = undefined;
  } else {
    problem = undefined;
    latest = ran.value;
  }
  if (unreadMemory !== undefined) {
    hostOf().redrawTray();
    return;
  }
  const before = memory;
  const step = stepChairRecovery({ memory, nowIso: new Date().toISOString(), reading: latest });
  const key = step.memory.streak?.key;
  if (step.reserve && key !== undefined) {
    await recover({ before, key, reserved: step.memory });
    return;
  }
  memory = step.memory;
  if (step.memory !== before) {
    await saveMemory({ next: memory });
  }
  hostOf().redrawTray();
}

/** Read the chair now, unless a read or the timer's own pass is already running. */
function checkChair(): void {
  if (reading || recovering) {
    return;
  }
  const chosen = hostOf().checkout();
  if (chosen.isErr()) {
    problem = chosen.error.message;
    hostOf().redrawTray();
    return;
  }
  reading = true;
  void readChair({ checkout: chosen.value });
}

/**
 * Start the timer: read the saved memory, then read the chair now and every half minute after.
 *
 * @param recoveryHost what the timer reads from the rest of the shell
 */
export function startChairRecovery({ recoveryHost }: { recoveryHost: ChairRecoveryHost }): void {
  host = recoveryHost;
  void (async () => {
    const saved = await readMemory();
    if (saved.isErr()) {
      unreadMemory = saved.error;
    } else {
      memory = settleInterruptedAttempt({ memory: saved.value, nowIso: new Date().toISOString() });
    }
    checkChair();
    setInterval(checkChair, READ_INTERVAL_MS);
  })();
}
