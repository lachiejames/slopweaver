/**
 * The effectful shell: read each monitor's source, project it, and hand the projection to its evaluator.
 *
 * Every read here is LOCAL. The monitors are verbs over local ledgers, which is also what makes the lane
 * usable: a pass that opened a network connection would take minutes, so it would run on a cadence measured in
 * hours, and a card that arrives hours after the condition is one the owner has already found themselves.
 *
 * ## `prs-backed-up` takes its document rather than fetching one
 *
 * `github landing` is a multi-minute GitHub read and it is a DOORED provider — rule 3 says the verb owns that
 * traffic, not this module. So the monitor reads a document `github landing --json` already wrote, handed in
 * with `--landing <path>` (`./landingSource.ts`), and reports `unmeasurable` NAMING THAT COMMAND when there is
 * none. The alternative — fetching inside the monitor — would put a second GitHub reader in the tree and make
 * every pass slow enough that nobody would schedule one.
 *
 * ## A failed read is `unmeasurable`, never `clear`
 *
 * Each leg catches its own failure and answers `unmeasurable` with what stopped it. One unreadable source
 * must not take the pass down: every other monitor is still answerable, and rule 6 says a surface that
 * silently reports nothing is the expensive failure.
 */
import type { Result } from "#lib/result.js";

import { machineNeverConfigured } from "../admit/profileFirstBoot.js";
import type { ClaudeDrawdownJournalPort } from "../claude/drawdownJournalStore.js";
import type { ClaudePlanProbesPort } from "../claude/planProbes.js";
import { type CodexFleetCapPort, readCodexFleetCapRecord } from "../codex/fleetCapPort.js";
import type { CodexSignInPort } from "../codex/signInPort.js";
import type { HandRegisterPort } from "../hand/registerPort.js";
import type { SlackAskLedgers } from "../live/ask/ports.js";
import type { RecipeStorePorts } from "../live/automation/ports.js";
import {
  type ConsoleSyncFailurePort,
  readConsoleSyncAppendFailures,
  readConsoleSyncFailures,
} from "../live/consoleSyncFailureStore.js";
import type { ListenerStateError } from "../live/listen/supervise/errors.js";
import type { ListenerHeartbeat } from "../live/listen/supervise/heartbeat.js";
import type { ListenerPorts } from "../live/listen/supervise/ports.js";
import { readListenerHeartbeat } from "../live/listen/supervise/store.js";
import type { OrgHealthPort } from "../orgHealth/port.js";
import type { PagePublished } from "../pages/published.js";
import type { PlanRegisterPort } from "../plans/port.js";
import { listSecretFileNames } from "../secrets/listing.js";
import { CREDENTIALS } from "../secrets/registry.js";
import { readRehearsalRecord } from "../store/backup/rehearsalRecord.js";

import { readAutomationHeldOnYou } from "./automationHeldOnYouSource.js";
import { readChairOffFable } from "./chairOffFableSource.js";
import { readClaudePlanUnusable } from "./claudePlanUnusableSource.js";
import { evaluateCodexFleetCapped } from "./codexFleetCapped.js";
import { readCodexResetFailed } from "./codexResetFailedSource.js";
import { readCodexPlanSignedOut } from "./codexSource.js";
import { evaluateConsoleSyncFailed } from "./consoleSyncFailed.js";
import { type MonitorRead, observeInOrder } from "./deferredEvidence.js";
import { evaluateBotOffTheAir } from "./evaluate.js";
import type { FleetHealthShownPort } from "./fleetHealthShownStore.js";
import { readFleetUnhealthy } from "./fleetHealthSource.js";
import { readFleetRunsDry } from "./fleetRunsDrySource.js";
import { type FseventsdSeams, readFseventsdBloated } from "./fseventsdBloatedSource.js";
import { HOST_WEEK_RUNS_OUT } from "./hostWeekRunsOutDefinition.js";
import { readHostWeekRunsOut } from "./hostWeekRunsOutSource.js";
import { readPrsBackedUp } from "./landingSource.js";
import { readMeetingPrepDue } from "./meetingPrepDueSource.js";
import { readOrgHealth } from "./orgHealthSource.js";
import { readProfileUnloaded } from "./profileUnloadedSource.js";
import { readPublicationLeak } from "./publicationLeak.js";
import { MONITOR_STEP_PREFIX } from "./registry.js";
import { readResyncSignedOut } from "./resyncSignedOutSource.js";
import { evaluateSecretAbsent } from "./secretAbsent.js";
import { readSteerAtRisk } from "./steerAtRiskSource.js";
import { stoppedRowReads } from "./stoppedSource.js";
import { evaluateStoreRehearsal } from "./storeRehearsal.js";
import { readTurnSignedOut } from "./turnSignedOutSource.js";
import type { MonitorId, MonitorObservation, MonitorReading } from "./types.js";

/** What `monitor check` was given to read from, beyond the state home itself. */
export interface MonitorInputs {
  readonly home: string;
  /** The instant to judge at, epoch milliseconds — `--now` replays a past pass exactly. */
  readonly nowMs: number;
  /**
   * The same instant as ISO-8601, as the caller was given it — the recipe calculus judges in ISO, and
   * rebuilding one from {@link MonitorInputs.nowMs} would be a second spelling of the clock to keep in step.
   */
  readonly nowIso: string;
  /** A `github landing --json` document, when the caller piped one in. */
  readonly landingPath: string | undefined;
  /**
   * Where Claude Code keeps transcripts, `~/.claude/projects` in production — `profile-unloaded` reads each running
   * session's boot records there. An input rather than read here, so a pass over a sandbox home never judges the
   * machine's own sessions.
   */
  readonly claudeProjectsDir: string;
  /**
   * The `ps` and `top` reads `fseventsd-bloated` finds fseventsd's footprint with, and its onset capture's reads. An input for the same reason again:
   * a pass in a test never judges the machine it runs on.
   */
  readonly processes: FseventsdSeams;
  /**
   * Where `codex-plan-signed-out`, `claude-plan-unusable`, `fleet-runs-dry` and `host-week-runs-out` read the plan register — `planRegisterPort()` from the verb,
   * a seam in a test. Required, so a pass in a test never reads, or imports into, a store the environment selected.
   */
  readonly registerPort: PlanRegisterPort;
  /**
   * Where `codex-fleet-capped` reads the record the last Codex fleet read filed —
   * `codexFleetCapPort()` from the verb, a seam in a test. Required for the same reason as
   * {@link MonitorInputs.registerPort}.
   */
  readonly fleetCapPort: CodexFleetCapPort;
  /**
   * Where `codex-plan-signed-out` reads each Codex store's sign-in observation — `codexSignInPort()` from the verb,
   * a seam in a test. Required for the same reason.
   */
  readonly signInPort: CodexSignInPort;
  /**
   * Where `claude-plan-unusable` reads each Claude plan's last probe — `claudePlanProbesPort()` from the verb, a seam
   * in a test. Required for the same reason.
   */
  readonly claudeProbesPort: ClaudePlanProbesPort;
  /**
   * Where `host-week-runs-out` reads the Claude drawdown journal — `claudeDrawdownJournalPort()` from the verb, a
   * seam in a test. Required for the same reason.
   */
  readonly drawdownPort: ClaudeDrawdownJournalPort;
  /**
   * Where `org-health` reads the incident snapshot — `orgHealthPort()` from the verb, a seam in a test. Required for
   * the same reason as {@link MonitorInputs.registerPort}.
   */
  readonly orgHealthPort: OrgHealthPort;
  /**
   * Where `meeting-prep-due` asks whether the due meeting's page is published — `pagePublishedInStore` from the verb,
   * a seam in a test. Required for the same reason as {@link MonitorInputs.registerPort}.
   */
  readonly pagePublished: PagePublished;
  /**
   * Where every monitor reads and writes the hand register — `deps.hand.register` from the verb, a seam in a test.
   * Required for the same reason as {@link MonitorInputs.registerPort}.
   */
  readonly handRegister: HandRegisterPort;
  /**
   * Where `fleet-unhealthy` reads what its last note showed — `deps.hand.fleetHealthShown` from the verb, an in-memory
   * port in a test. Required for the same reason as {@link MonitorInputs.registerPort}.
   */
  readonly fleetHealthShown: FleetHealthShownPort;
  /**
   * Where `turn-signed-out` reads the ask lifecycle — `slackAskLedgers()` from the verb, a seam in a test. Required for the
   * same reason as {@link MonitorInputs.registerPort}.
   */
  readonly askLedgers: SlackAskLedgers;
  /** Where `console-sync-failed` reads the console's failed-refresh ledger — `consoleSyncFailurePort()` from the verb. */
  readonly consoleSyncFailures: ConsoleSyncFailurePort;
  /** Where `fleet-unhealthy` reads the listener's arm journal — `listenerPorts()` from the verb. */
  readonly listener: ListenerPorts;
  /**
   * The recipe registers `automation-held-on-you`, the stopped rows, `resync-signed-out` and `fleet-unhealthy` read —
   * `recipeStorePorts()` from the verb.
   */
  readonly recipe: RecipeStorePorts;
  /**
   * The one monitor to run, or absent for all of them. A standing recipe row runs one monitor on its own
   * cadence; every other monitor's cards are untouched, because the pass settles per reading.
   */
  readonly only?: MonitorId | undefined;
}

/**
 * Read and evaluate `bot-off-the-air` off the listener heartbeat, keeping the raw read beside the reading so
 * `fleet-unhealthy` judges never-armed off the SAME observation (`./fleetHealth.ts` § listenerNeverArmed): a second
 * read could find absent what this one found unreadable, and excuse a real blind spot.
 */
function readBotOffTheAir({ home, nowMs }: { home: string; nowMs: number }): {
  readonly heartbeat: Result<ListenerHeartbeat | undefined, ListenerStateError>;
  readonly reading: MonitorReading;
} {
  const heartbeat = readListenerHeartbeat({ home });
  if (heartbeat.isErr()) {
    return {
      heartbeat,
      reading: {
        because: `the listener heartbeat could not be read: ${heartbeat.error.message}`,
        monitorId: "bot-off-the-air",
        state: "unmeasurable",
      },
    };
  }
  return { heartbeat, reading: evaluateBotOffTheAir({ heartbeat: heartbeat.value, nowMs }) };
}

/**
 * Read and evaluate `secret-absent` off the secrets store's file NAMES — never a value, never a file opened.
 *
 * A store that could not be listed is `unmeasurable`: read as empty, it would say nothing is stored, every group
 * would have no stored member, and the monitor would answer `clear` over a store it never saw.
 */
function readSecretAbsent({ home }: { home: string }): MonitorReading {
  const names = listSecretFileNames({ home });
  if (names.isErr()) {
    return {
      because: `the secrets store could not be listed: ${names.error.message}`,
      monitorId: "secret-absent",
      state: "unmeasurable",
    };
  }
  return evaluateSecretAbsent({ specs: CREDENTIALS, storedNames: new Set(names.value) });
}

/**
 * Memoise one read for a pass: the first caller reads, every later one is handed the same value.
 *
 * @param read the source read, run at most once
 * @returns a thunk answering that one value
 */
function readOnce<T>({ read }: { read: () => T }): () => T {
  let held: { readonly value: T } | undefined;
  return () => {
    if (held !== undefined) {
      return held.value;
    }
    const value = read();
    held = { value };
    return value;
  };
}

/** `console-sync-failed`: the console's failed-refresh ledger and its fallback under this home, judged at this instant. */
async function readConsoleSyncFailed({
  consoleSyncFailures,
  home,
  nowIso,
}: {
  consoleSyncFailures: ConsoleSyncFailurePort;
  home: string;
  nowIso: string;
}): Promise<MonitorReading> {
  return evaluateConsoleSyncFailed({
    appendFailures: readConsoleSyncAppendFailures({ home }),
    ledger: await readConsoleSyncFailures({ consoleSyncFailures, home }),
    nowIso,
  });
}

/** `profile-unloaded`, judged against whether this machine was ever configured: a first boot has no profile to lose. */
async function readProfileUnloadedHere({
  home,
  nowMs,
  projectsDir,
  register,
}: {
  home: string;
  nowMs: number;
  projectsDir: string;
  register: HandRegisterPort;
}): Promise<MonitorReading> {
  return readProfileUnloaded({
    home,
    neverConfigured: () => machineNeverConfigured({ home }),
    nowMs,
    projectsDir,
    register,
  });
}

/**
 * The two plan-health reads, Codex's then Claude's, each over the plan register and its own record of what the last
 * probe found.
 */
function planHealthReads({ inputs }: { inputs: MonitorInputs }): readonly MonitorRead[] {
  const { claudeProbesPort, handRegister, home, registerPort, signInPort } = inputs;
  return [
    {
      id: "codex-plan-signed-out",
      read: () => readCodexPlanSignedOut({ home, port: registerPort, signInPort }),
    },
    {
      id: "claude-plan-unusable",
      read: () => readClaudePlanUnusable({ handRegister, home, port: registerPort, probesPort: claudeProbesPort }),
    },
  ];
}

/** `host-week-runs-out`, over the drawdown journal and the plan register, its cards under its own step prefix. */
function hostWeekRunsOutRead({ inputs }: { inputs: MonitorInputs }): MonitorRead {
  const { drawdownPort, handRegister, home, nowIso, registerPort } = inputs;
  return {
    id: "host-week-runs-out",
    read: () =>
      readHostWeekRunsOut({
        drawdownPort,
        handRegister,
        home,
        nowIso,
        port: registerPort,
        stepPrefix: `${MONITOR_STEP_PREFIX}${HOST_WEEK_RUNS_OUT.prefix}-`,
      }),
  };
}

/**
 * Run every monitor once, in the registry's order — or only the one named.
 *
 * Each read is a thunk, so a pass for one monitor reads only that monitor's source. Collection only: no observation's
 * `afterActions` has run when this returns, and the pass runs them after every card action, or hands them to its
 * caller's holder unrun (`./pass.ts`).
 *
 * @param inputs the home, the instant, any document handed in, and the one monitor to run
 * @returns one observation per monitor run, its deferred evidence effect not yet run
 */
export async function readAllMonitors({ inputs }: { inputs: MonitorInputs }): Promise<readonly MonitorObservation[]> {
  const { claudeProjectsDir, home, nowMs, nowIso, landingPath, only, processes, registerPort } = inputs;
  const { askLedgers, consoleSyncFailures, fleetCapPort, handRegister, orgHealthPort, pagePublished, recipe } = inputs;
  // The listener is read once a pass, by whichever of `fleet-unhealthy` and `bot-off-the-air` asks first.
  const listener = readOnce({ read: () => readBotOffTheAir({ home, nowMs }) });
  // Likewise the sign-in walls, by `resync-signed-out` and by `fleet-unhealthy`'s line for each row it stopped.
  const signIn = readOnce({ read: () => readResyncSignedOut({ home, recipe, register: handRegister }) });
  const reads: readonly MonitorRead[] = [
    {
      id: "automation-held-on-you",
      read: () => readAutomationHeldOnYou({ definitions: recipe.definitions, home, register: handRegister }),
    },
    ...stoppedRowReads({ home, nowIso, recipe, register: handRegister }),
    ...planHealthReads({ inputs }),
    { id: "secret-absent", read: () => readSecretAbsent({ home }) },
    { id: "turn-signed-out", read: () => readTurnSignedOut({ asks: askLedgers.asks, home, register: handRegister }) },
    { id: "resync-signed-out", read: signIn },
    { id: "publication-leak", read: () => readPublicationLeak({ home }) },
    {
      id: "codex-fleet-capped",
      read: async () =>
        evaluateCodexFleetCapped({ nowIso, read: await readCodexFleetCapRecord({ home, port: fleetCapPort }) }),
    },
    { id: "codex-reset-failed", read: () => readCodexResetFailed({ home, nowIso }) },
    { id: "prs-backed-up", read: () => readPrsBackedUp({ landingPath }) },
    { id: "bot-off-the-air", read: () => listener().reading },
    { id: "chair-off-fable", read: () => readChairOffFable({ home }) },
    { id: "fseventsd-bloated", read: () => readFseventsdBloated({ home, nowMs, processes }) },
    { id: "store-rehearsal-failed", read: () => evaluateStoreRehearsal({ record: readRehearsalRecord({ home }) }) },
    { id: "fleet-runs-dry", read: () => readFleetRunsDry({ home, nowIso, port: registerPort }) },
    hostWeekRunsOutRead({ inputs }),
    fleetUnhealthyRead({ inputs, listener, signIn }),
    { id: "console-sync-failed", read: () => readConsoleSyncFailed({ consoleSyncFailures, home, nowIso }) },
    { id: "org-health", read: () => readOrgHealth({ home, nowMs, port: orgHealthPort, register: handRegister }) },
    {
      id: "profile-unloaded",
      read: () => readProfileUnloadedHere({ home, nowMs, projectsDir: claudeProjectsDir, register: handRegister }),
    },
    { id: "steer-at-risk", read: () => readSteerAtRisk({ home, nowIso, register: handRegister }) },
    // After fleet health, org health, an unloaded profile and a steer at risk: each draws in front of the notes
    // already up, and a meeting starting within the hour is the note the owner needs on top, a level above them all.
    { id: "meeting-prep-due", read: () => readMeetingPrepDue({ home, nowMs, pagePublished, register: handRegister }) },
  ];
  // One read at a time, in the registry's order, so `bot` and `signIn` are each read by whichever asks first.
  return observeInOrder({ only, reads });
}

/**
 * `fleet-unhealthy`'s read, over the pass's one listener read and one sign-in read.
 *
 * @param inputs what the pass reads from, the memory's register, the recipe registers and the arm journal among them
 * @param listener the pass's shared `bot-off-the-air` read
 * @param signIn the pass's shared `resync-signed-out` read
 * @returns the monitor's read
 */
function fleetUnhealthyRead({
  inputs,
  listener,
  signIn,
}: {
  inputs: MonitorInputs;
  listener: () => ReturnType<typeof readBotOffTheAir>;
  signIn: () => Promise<MonitorReading>;
}): MonitorRead {
  return {
    id: "fleet-unhealthy",
    read: async () =>
      readFleetUnhealthy({
        fleetHealthShown: inputs.fleetHealthShown,
        handRegister: inputs.handRegister,
        home: inputs.home,
        listener: { ...listener(), arms: inputs.listener.arms },
        nowIso: inputs.nowIso,
        recipe: inputs.recipe,
        signIn: await signIn(),
      }),
  };
}
