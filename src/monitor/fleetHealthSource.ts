/**
 * `fleet-unhealthy`'s shell: read every slot attempt started inside the window, probe each holder pid, take the
 * pass's listener heartbeat read and read the arm record beside it (`./fleetHealthListener.ts`), the repairs in hand and
 * what the last note showed (`./fleetHealthShownStore.ts`), and hand them to the pure verdict (`./fleetHealth.ts`).
 *
 * The ledger is the store's `recipe-slot-attempts` register, one row per firing keyed by a hash, so nothing can be
 * filtered by key: one paged scan reads every row, and an attempt that started before the window is dropped before its
 * holder is probed.
 */
import type { Result } from "#lib/result.js";

import { noteUpNow } from "../hand/note/standing.js";
import type { HandRegisterPort } from "../hand/registerPort.js";
import { openHandSteps } from "../hand/row.js";
import { readHandRegister } from "../hand/store.js";
import { type ProcessAlive, recipeHolderAlive } from "../live/automation/holderLiveness.js";
import type { RecipeStorePorts } from "../live/automation/ports.js";
import type { RecipeSlotAttemptPort } from "../live/automation/slotAttemptPort.js";
import type { ListenerStateError } from "../live/listen/supervise/errors.js";
import type { ListenerHeartbeat } from "../live/listen/supervise/heartbeat.js";
import type { ListenerArmPort } from "../live/listen/supervise/ports.js";
import { readActiveResyncStates } from "../live/resync/activeState.js";

import { evaluateFleetUnhealthy, tallyAttempts } from "./fleetHealth.js";
import { FLEET_HEALTH_WINDOW_MS, type ProbedAttempt } from "./fleetHealthAttempts.js";
import { fatesOf } from "./fleetHealthFateReads.js";
import { fleetNoteUp } from "./fleetHealthHand.js";
import { neverArmedOn } from "./fleetHealthListener.js";
import type { FleetHealthShownPort } from "./fleetHealthShownStore.js";
import { readRepairs } from "./stoppedSource.js";
import type { MonitorReading } from "./types.js";

/** Every attempt the window can hold, and the files that did not read. */
interface LedgerRead {
  readonly attempts: readonly ProbedAttempt[];
  readonly unread: readonly string[];
}

/**
 * Read the slot ledger's attempts that started inside the window, each holder pid probed.
 *
 * An empty register is a ledger nothing has written yet — no firing, so none failed. A store that will not answer is
 * returned as the reason, which the caller reads as unmeasurable, never as a healthy fleet; a row that will not decode
 * is named among the unread.
 *
 * @param slotAttempts the slot ledger's port
 * @param home the Slopweaver home whose ledger is read
 * @param sinceMs the window's start, epoch milliseconds
 * @param processAlive probes a holder pid
 * @returns the attempts and the unread rows, or why the ledger would not read
 */
export async function readWindowAttempts({
  slotAttempts,
  home,
  sinceMs,
  processAlive,
}: {
  slotAttempts: RecipeSlotAttemptPort;
  home: string;
  sinceMs: number;
  processAlive: ProcessAlive;
}): Promise<LedgerRead | { readonly because: string }> {
  const scanned = await slotAttempts.scan({ home });
  if (scanned.isErr()) {
    return { because: `the slot ledger would not read: ${scanned.error.message}` };
  }
  const attempts: ProbedAttempt[] = [];
  const unread: string[] = [];
  for (const { key, attempt } of scanned.value) {
    if (attempt.isErr()) {
      unread.push(key);
      continue;
    }
    if (Date.parse(attempt.value.startedAtIso) < sinceMs) {
      continue;
    }
    const holderAlive = attempt.value.holderPid === null ? null : processAlive({ pid: attempt.value.holderPid });
    attempts.push({ attempt: attempt.value, holderAlive });
  }
  return { attempts, unread };
}

/**
 * The window's slot attempts of rows that still exist. A retired row's failures are not the fleet's health: its row
 * will never run again (a retired schedule leaves no live row). Kept whole when the definitions cannot say
 * which rows exist (`../live/resync/activeState.ts`).
 *
 * @param home the Slopweaver home
 * @param nowIso the instant the window ends at
 * @param recipe the recipe registers, of which the resync records and the definitions are read
 * @returns the filtered read and why it may have kept a retired row, or why the ledger would not list
 */
async function liveWindowAttempts({
  home,
  nowIso,
  recipe,
}: {
  home: string;
  nowIso: string;
  recipe: RecipeStorePorts;
}): Promise<
  | { readonly because: string }
  | {
      readonly read: LedgerRead;
      readonly definitionProblem: string | null;
    }
> {
  const windowRead = await readWindowAttempts({
    home,
    processAlive: recipeHolderAlive,
    sinceMs: Date.parse(nowIso) - FLEET_HEALTH_WINDOW_MS,
    slotAttempts: recipe.slotAttempts,
  });
  if ("because" in windowRead) {
    return { because: windowRead.because };
  }
  const active = await readActiveResyncStates({
    definitions: recipe.definitions,
    home,
    resyncState: recipe.resyncState,
  });
  return {
    definitionProblem: active.definitionProblem,
    read: {
      ...windowRead,
      attempts: windowRead.attempts.filter((probed) => active.isLive({ recipeId: probed.attempt.recipeId })),
    },
  };
}

/**
 * Read and evaluate `fleet-unhealthy`.
 *
 * @param home the Slopweaver home
 * @param nowIso the instant to judge at
 * @param listener `bot-off-the-air`'s reading this same pass, so the listener is read once, the raw heartbeat
 *   read it was judged from, and the arm journal, which with the arm record says never-armed
 * @param handRegister the hand register's door
 * @param fleetHealthShown the register holding what the last note showed
 * @param recipe the recipe registers, of which the slot attempts, repairs, resync records and definitions are read
 * @returns the reading — unmeasurable only when the ledger would not list or the memory's register would not answer
 */
export async function readFleetUnhealthy({
  fleetHealthShown,
  home,
  nowIso,
  listener,
  signIn,
  handRegister,
  recipe,
}: {
  fleetHealthShown: FleetHealthShownPort;
  home: string;
  nowIso: string;
  handRegister: HandRegisterPort;
  recipe: RecipeStorePorts;
  listener: {
    readonly arms: ListenerArmPort;
    readonly reading: MonitorReading;
    readonly heartbeat: Result<ListenerHeartbeat | undefined, ListenerStateError>;
  };
  /** `resync-signed-out`'s reading this same pass, so a row's line says its sign-in card only when one is carried. */
  signIn: MonitorReading;
}): Promise<MonitorReading> {
  const live = await liveWindowAttempts({ home, nowIso, recipe });
  if ("because" in live) {
    return { because: live.because, monitorId: "fleet-unhealthy", state: "unmeasurable" };
  }
  const { read, definitionProblem } = live;
  const tally = tallyAttempts({ attempts: read.attempts, nowIso });
  const failing = [...new Set([...tally.failing, ...tally.died])];
  const repairs = await readRepairs({ home, repairs: recipe.repairs, stopped: new Set(failing) });
  // A memory register that will not answer is no "first ever note": the reading is unmeasurable, named, so no row is
  // passed off as news or as already shown.
  const memory = await fleetHealthShown.read({ home });
  if (memory.isErr()) {
    return { because: memory.error.message, monitorId: "fleet-unhealthy", state: "unmeasurable" };
  }
  // An unreadable register joins no card, so every row falls to what the fleet is doing — named, never guessed.
  const register = await readHandRegister({ home, register: handRegister });
  const openSteps = register.isErr() ? [] : openHandSteps({ rows: register.value.rows });
  return evaluateFleetUnhealthy({
    inputs: {
      attempts: read.attempts,
      blindSpot: blindSpotOf({
        definitionProblem,
        registerProblem: register.isErr() ? register.error.message : undefined,
        repairProblem: repairs.problem,
        unreadFiles: read.unread.length,
      }),
      bot: listener.reading,
      fates: await fatesOf({ failing, home, openSteps, recipe, repairing: repairs.taken, signIn }),
      listenerNeverArmed: await neverArmedOn({ arms: listener.arms, heartbeat: listener.heartbeat, home }),
      noteUp: fleetNoteUp({ openSteps, showing: (stepId) => cardNoteUp({ home, stepId }) }),
      repairing: repairs.taken.size,
      shown: memory.value,
    },
    nowIso,
  });
}

/**
 * Everything the reading could not see, as one blind spot: slot-attempt files that did not read, a roster that could
 * not say which rows exist, repairs that would not read, and a hand register that would not read.
 *
 * @param unreadFiles how many slot-attempt files did not read
 * @param definitionProblem why the roster could not say which rows exist, or null
 * @param repairProblem why the repairs in hand would not read
 * @param registerProblem why the hand register would not read
 * @returns the blind spot, or undefined when every source read whole
 */
function blindSpotOf({
  unreadFiles,
  definitionProblem,
  repairProblem,
  registerProblem,
}: {
  unreadFiles: number;
  definitionProblem: string | null;
  repairProblem: string | undefined;
  registerProblem: string | undefined;
}): string | undefined {
  const spots = [
    ...(unreadFiles === 0 ? [] : [`${String(unreadFiles)} slot-attempt file(s) did not read`]),
    ...(definitionProblem === null ? [] : [definitionProblem]),
    ...(repairProblem === undefined ? [] : [repairProblem]),
    ...(registerProblem === undefined ? [] : [`the hand register did not read: ${registerProblem}`]),
  ];
  return spots.length === 0 ? undefined : spots.join("; ");
}

/**
 * Whether one card's note is on the owner's screen now. A note whose files will not read counts as not up: the cost is a
 * closed card's button left standing until the next note, never a note the owner put away raised again.
 *
 * @param home the Slopweaver home
 * @param stepId the open card whose note is read
 * @returns true only when the note reads as up
 */
function cardNoteUp({ home, stepId }: { home: string; stepId: string }): boolean {
  const up = noteUpNow({ clock: () => new Date().toISOString(), home, id: stepId });
  return up.isOk() && up.value;
}
