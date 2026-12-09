/**
 * The shell half of `tick close`'s fleet health gate (`../../../supervisor/fleetHealthGate.ts`): one rehearsal pass
 * of `fleet-unhealthy` over the live hand register, the gate's hatch, and the refusal it prints.
 *
 * A rehearsal and never `--fire`: the close DECIDES before it writes anything (`./tickClosePrepare.ts`), so the gate
 * reads whether the card is open and its note up, and leaves posting or raising it to the command its refusal names.
 */
import { claudeDrawdownJournalPort } from "../../../claude/drawdownJournalStore.js";
import { claudePlanProbesPort } from "../../../claude/planProbes.js";
import { codexFleetCapPort } from "../../../codex/fleetCapPort.js";
import { codexSignInPort } from "../../../codex/signInPort.js";
import { CONSOLE_URL_ENV, consoleBaseFrom } from "../../../hand/consoleLink.js";
import type { NoteStanding } from "../../../hand/note/standing.js";
import type { HandRegisterPort } from "../../../hand/registerPort.js";
import type { HandHoldPorts } from "../../../hand/statePorts.js";
import { type HandRegisterRead, readOpenHandSteps } from "../../../hand/store.js";
import { hatchFor } from "../../../hatch/lookup.js";
import { hatchOpen } from "../../../hatch/open.js";
import { hatchRefusalLines } from "../../../hatch/render.js";
import { parseIsoMs } from "../../../lib/date.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { slackAskLedgers } from "../../../live/ask/ports.js";
import { recipeStorePorts } from "../../../live/automation/ports.js";
import { consoleSyncFailurePort } from "../../../live/consoleSyncFailureStore.js";
import { listenerPorts } from "../../../live/listen/supervise/ports.js";
import type { FleetHealthShownPort } from "../../../monitor/fleetHealthShownStore.js";
import { productionFseventsdSeams } from "../../../monitor/fseventsdBloatedSource.js";
import { monitorNoteStanding } from "../../../monitor/kindAnswerGate.js";
import { openIdsForMonitor } from "../../../monitor/openCards.js";
import { runMonitorPass } from "../../../monitor/pass.js";
import { monitorDefinition } from "../../../monitor/registry.js";
import type { MonitorInputs } from "../../../monitor/sources.js";
import type { KindAnswerPorts, MonitorStatePorts } from "../../../monitor/statePorts.js";
import type { MonitorId } from "../../../monitor/types.js";
import { orgHealthPort } from "../../../orgHealth/port.js";
import { pagePublishedInStore } from "../../../pages/published.js";
import { planRegisterPort } from "../../../plans/port.js";
import {
  type EscalationRead,
  type EscalationVerdict,
  FLEET_HEALTH_MONITOR,
} from "../../../supervisor/fleetHealthGate.js";
import { claudeProjectsDir } from "../../../transcripts/source.js";

/** The command that posts the card, which every refusal names. */
const FLEET_HEALTH_FIRE_COMMAND = `slopweaver monitor check --only ${FLEET_HEALTH_MONITOR} --fire`;

/**
 * Whether the `unescalated-fleet-health` hatch is open for this invocation.
 *
 * @returns true when the ambient variable is set
 */
export function fleetHealthHatchOpen(): boolean {
  return hatchOpen({
    env: process.env,
    id: "unescalated-fleet-health",
    nowIso: new Date().toISOString(),
  });
}

/**
 * Run one rehearsal pass of the fleet health monitor over the live register.
 *
 * @param home the state home the ledgers and the register live under
 * @param nowIso the tick's own instant, which the verdict is judged at
 * @param noteClock the wall clock each open card's note is judged at
 * @param register the hand register's door
 * @param holds the Later, snooze, mute and hold-until-worse registers each card's note standing asks, and the
 *   fleet-health note's memory the rehearsal reads
 * @returns the pass, or why it could not run
 */
export async function readFleetHealthLive({
  holds,
  home,
  nowIso,
  noteClock,
  register,
}: {
  holds: HandHoldPorts & MonitorStatePorts;
  home: string;
  nowIso: string;
  noteClock: () => string;
  register: HandRegisterPort;
}): Promise<EscalationRead> {
  return readEscalationLive({ holds, home, monitorId: FLEET_HEALTH_MONITOR, noteClock, nowIso, register });
}

/**
 * Run one rehearsal pass of one escalating monitor over the live register, with its open cards' notes.
 *
 * @param home the state home the ledgers and the register live under
 * @param monitorId the escalating monitor to rehearse
 * @param nowIso the tick's own instant, which the verdict is judged at
 * @param register the hand register's door
 * @param noteClock the wall clock each open card's note is judged at, read once its files have been: a live panel
 *   beats about once a second, so judged at the tick's instant — taken before the close's slower reads — its newest
 *   beat is in the future, which the liveness check rightly refuses, and every note on the owner's screen reads as gone
 * @param holds the Later, snooze, mute and hold-until-worse registers each card's note standing asks — one down is the
 *   read's unreadable verdict — and the fleet-health note's memory the rehearsal reads
 * @returns the pass, or why it could not run
 */
export async function readEscalationLive({
  holds,
  home,
  monitorId,
  nowIso,
  noteClock,
  register: port,
}: {
  holds: HandHoldPorts & MonitorStatePorts;
  home: string;
  monitorId: MonitorId;
  nowIso: string;
  noteClock: () => string;
  register: HandRegisterPort;
}): Promise<EscalationRead> {
  const nowMs = parseIsoMs({ tsIso: nowIso });
  if (nowMs === undefined) {
    return { kind: "unreadable", why: `the tick's instant ${nowIso} is not an ISO-8601 instant` };
  }
  const register = await readWholeRegister({ home, register: port });
  if (register.kind === "unreadable") {
    return register;
  }
  const open = register.steps;
  const openIds = open.map((step) => step.id);
  const cards = openIdsForMonitor({ openIds, prefix: monitorDefinition({ monitorId }).prefix });
  const notes = await readNoteStandings({ clock: noteClock, holds, home, stepIds: cards });
  if (notes.isErr()) {
    return { kind: "unreadable", why: noteUnreadable(notes.error) };
  }
  const outcome = await runMonitorPass({
    consoleBase: consoleBaseFrom({ configured: process.env[CONSOLE_URL_ENV] }),
    fire: false,
    holds,
    inputs: liveInputs({ fleetHealthShown: holds.fleetHealthShown, home, monitorId, nowIso, nowMs, register: port }),
    nowIso,
    openIds,
    openWithDecision: new Set(open.filter((step) => step.decision !== undefined).map((step) => step.id)),
    postedBy: "supervisor tick close",
    postedIds: register.postedIds,
    // A rehearsal never posts, so it never raises a note.
    openPage: () => Promise.resolve(err("a rehearsal opens no page")),
    raiseNote: () => Promise.resolve(err("a rehearsal raises no note")),
  });
  return { kind: "read", notes: notes.value, outcome };
}

/**
 * What the rehearsal's one monitor reads: the live stores and seams, at the tick's instant.
 *
 * @param monitorId the escalating monitor the pass reads alone
 * @param register the hand register's door
 * @param fleetHealthShown the register holding what the last fleet-health note showed
 * @returns the pass's inputs
 */
function liveInputs({
  fleetHealthShown,
  home,
  monitorId,
  nowIso,
  nowMs,
  register,
}: {
  fleetHealthShown: FleetHealthShownPort;
  home: string;
  monitorId: MonitorId;
  nowIso: string;
  nowMs: number;
  register: HandRegisterPort;
}): MonitorInputs {
  return {
    askLedgers: slackAskLedgers(),
    claudeProbesPort: claudePlanProbesPort(),
    claudeProjectsDir: claudeProjectsDir(),
    consoleSyncFailures: consoleSyncFailurePort(),
    drawdownPort: claudeDrawdownJournalPort(),
    fleetCapPort: codexFleetCapPort(),
    fleetHealthShown,
    handRegister: register,
    home,
    landingPath: undefined,
    listener: listenerPorts(),
    nowIso,
    nowMs,
    only: monitorId,
    orgHealthPort: orgHealthPort(),
    pagePublished: pagePublishedInStore,
    processes: productionFseventsdSeams({ home }),
    recipe: recipeStorePorts(),
    registerPort: planRegisterPort(),
    signInPort: codexSignInPort(),
  };
}

/**
 * Read the open hand register WHOLE: a line that would not read may be this monitor's own card, so one unparsed
 * line refuses the read rather than judging the rest clean.
 *
 * @returns every open step and every posted id, or the escalation read's own unreadable verdict
 */
async function readWholeRegister({
  home,
  register: port,
}: {
  home: string;
  register: HandRegisterPort;
}): Promise<
  | ({ readonly kind: "steps" } & Pick<HandRegisterRead, "postedIds" | "steps">)
  | Extract<EscalationRead, { kind: "unreadable" }>
> {
  const register = await readOpenHandSteps({ home, register: port });
  if (register.isErr()) {
    return { kind: "unreadable", why: `the hand register would not read: ${register.error.message}` };
  }
  const { postedIds, steps, unparsed } = register.value;
  if (unparsed.length > 0) {
    const lines = unparsed.map((problem) => problem.message).join("; ");
    return { kind: "unreadable", why: `${String(unparsed.length)} hand-register line(s) would not read: ${lines}` };
  }
  return { kind: "steps", postedIds, steps };
}

/**
 * Read where each card's note stands, stopping at the first that will not read.
 *
 * @param clock the wall clock each note is judged at
 * @param holds the Later, snooze, mute and hold-until-worse registers each standing asks
 * @returns each card's standing, or the note that would not read and why
 */
async function readNoteStandings({
  clock,
  holds,
  home,
  stepIds,
}: {
  clock: () => string;
  holds: HandHoldPorts & KindAnswerPorts;
  home: string;
  stepIds: Iterable<string>;
}): Promise<Result<{ stepId: string; standing: NoteStanding }[], { stepId: string; message: string }>> {
  const notes: { stepId: string; standing: NoteStanding }[] = [];
  for (const stepId of stepIds) {
    // A muted kind's note, or one the owner holds until worse, reads dismissed: they took it down, so tick close must not
    // refuse forever over its absence.
    const standing = await monitorNoteStanding({ clock, holds, home, id: stepId });
    if (standing.isErr()) {
      return err({ message: standing.error.message, stepId });
    }
    notes.push({ standing: standing.value, stepId });
  }
  return ok(notes);
}

/** The unreadable verdict's line for a note that would not read. */
function noteUnreadable({ stepId, message }: { stepId: string; message: string }): string {
  return `the note of ${stepId} would not read: ${message}`;
}

/**
 * Render the fleet health gate's refusal: what the verdict says is failing, and the one command that posts it.
 *
 * @param verdict the refused or unreadable verdict
 * @returns the hatch's four lines, then one line per unposted card, then the way out
 */
export function fleetHealthRefusalLines({
  verdict,
}: {
  verdict: Exclude<EscalationVerdict, { kind: "clean" }>;
}): readonly string[] {
  const hatch = hatchFor({ id: "unescalated-fleet-health" });
  if (verdict.kind === "unreadable") {
    return [
      ...hatchRefusalLines({ detail: `the fleet health verdict could not be read — ${verdict.why}`, hatch }),
      `Fix what that names and re-run this; \`${FLEET_HEALTH_FIRE_COMMAND}\` prints the same reading. It refuses ` +
        "rather than passing, because a check that reports clean on an input it never saw is worse than no check.",
    ];
  }
  return [
    ...hatchRefusalLines({
      detail: `this tick read a TRIPPED fleet health verdict and its floating note is not up — ${verdict.label}`,
      hatch,
    }),
    ...verdict.unposted.map((line) => `  ${line}`),
    `Run the command a line names — \`${FLEET_HEALTH_FIRE_COMMAND} --by-session <this workspace>\` posts a card ` +
      "not yet posted — and re-run this. A refusal either prints is the defect to fix, never a reason to open the hatch.",
  ];
}
