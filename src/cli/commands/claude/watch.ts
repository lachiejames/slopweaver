/**
 * The `claude watch` shell: a foreground, model-free loop that keeps every credential store alive and says
 * what the fleet WOULD do about its budgets.
 *
 * ## Why this is legal under doctrine rule 2, stated rather than assumed
 *
 * No model runs here, ever. The loop reads rate-limit headers, runs the CLI's own refresh under a store that
 * is due one or that the provider refused on an expired token, and prints. It is the same standing this repo already grants
 * `listen --follow`: it records and switches, and never answers. Three properties keep that true and each
 * is enforced by something rather than remembered —
 *
 * - it runs in the FOREGROUND of a visible session, so the owner can watch it and interrupt it mid-tick;
 * - it uses `execFileSync` only, which blocks and therefore cannot outlive the process that started it —
 *   the `no-headless` gate permits exactly that member and bans every asynchronous one;
 * - it is not a scheduled job and never becomes one. There is no `.plist` here, nothing activates launchd,
 *   and a future session reaching for one should read this paragraph as the reason not to.
 *
 * ## It rotates, and there is no flag to turn that on
 *
 * This loop used to report what it WOULD do and reach no swap at all, so that enabling rotation would
 * arrive as a change to this file. The owner ruled against that in the plainest terms they had:
 * a report they have to act on is a manual step, and a manual step at four in the morning is the stall the
 * whole feature exists to remove.
 *
 * What replaced the flag is the guard set underneath it, not trust. Four of them, each closing something
 * that has actually gone wrong here:
 *
 * - **The swap checks IN before it checks OUT.** The active slot's credential goes back to the store it came
 *   from first, so no store is left holding a token the slot then refreshes past. A refresh revokes the copy,
 *   and a revoked store is the one kind that needs the owner's own hand to repair.
 * - **The write carries a size threshold, an argv fallback and a backup-and-rollback.** That is what the
 *   outage cost, when a silently truncated `security` stdin line destroyed the credential every
 *   session on the machine was using.
 * - **The target can only be a plan that answered a gauge this tick**, because selection runs over readings
 *   and a store that did not answer has none. The fleet cannot be rotated onto a dead store.
 * - **The plan just left is held out until its own reset**, so two plans near the wall cannot hand the fleet
 *   back and forth on every cycle.
 *
 * `--dry-run` still reports a tick with no effect whatsoever, which is how each guard is proven against real
 * stores before it is trusted with them.
 *
 * The other thing it writes is each non-active store's own credential, in place, by refreshing it. That is
 * the entire point of keep-alive and it touches no slot a running session authenticates with.
 *
 * ## A slot holding nothing is not the same as a slot nobody could name
 *
 * The BLANKET hold — touch nothing when no plan can be named — rests on "any store could be the one whose
 * account the active slot holds". A slot holding no usable credential has already answered that: it holds
 * nobody's. Treating it as ambiguity instead is what broke keep-alive outright: MEASURED, the
 * default slot's credential had expired, so no probe could attribute it and no
 * store byte-matched it, every unpinned tick concluded `unknown`, and `unknown` holds EVERY store back. The
 * loop whose one job is to keep four stores alive refreshed none of them for seven days.
 *
 * `readActiveSlot` is the positive finding that closes it, and it releases that one hold only — the
 * byte-comparison guard above survives a dead slot. `ActiveSlotHolding` carries the rest of the reasoning.
 */
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { ClaudeStoreIdentity } from "../../../claude/checkoutIdentity.js";
import type { ClaudeAccount } from "../../../claude/contracts.js";
import { type ClaudeDrawdownJournalPort, claudeDrawdownJournalPort } from "../../../claude/drawdownJournalStore.js";
import type { ClaudeGaugeOutcome } from "../../../claude/gaugeRender.js";
import { parseStoreTouches, recordStoreTouch, type StoreTouch } from "../../../claude/keepAlive.js";
import { touchOneStore, touchProblemLine } from "../../../claude/keepAliveTouch.js";
import { repairSeams } from "../../../claude/probeRepair.js";
import type { ClaudeRotationState } from "../../../claude/rotationState.js";
import { recoveryEta, renderWatchLines, watchTickDocument } from "../../../claude/watchReport.js";
import type { ClaudeWatchSession } from "../../../claude/watchSession.js";
import {
  type ClaudeWatchStateError,
  type ClaudeWatchStatePort,
  claudeWatchStatePort,
} from "../../../claude/watchState.js";
import type { WatchTickPlan } from "../../../claude/watchTick.js";
import { slopweaverHome } from "../../../homeDir.js";
import { readJsonFile, writeJsonFile } from "../../../lib/jsonFile.js";
import { logger } from "../../../lib/logger.js";
import { launchedCheckout } from "../../../live/standing/processes.js";
import { type PlanRegisterPort, planRegisterPort } from "../../../plans/port.js";
import type { ClaudeThresholds } from "../../../plans/thresholds.js";
import { claudeWatchRuntimePaths } from "../../../stateRuntime.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { admitClaudeWatch, runReleasedWatch } from "./watchAdmission.js";
import { parseClaudeWatchArgs } from "./watchArgs.js";
import { type ClaudeWatchPlans, rereadWatchPlans, watchOpeningLines, watchPlans } from "./watchPlans.js";
import {
  nextWatchState,
  planWithoutRecommendation,
  readWatchState,
  type WatchStateRead,
  watchStateFailureLine,
} from "./watchRecord.js";
import { type ClaudeRotation, observeRotationRecommendation, rotationLines } from "./watchRotation.js";
import { storeLives } from "./watchSlotReads.js";
import { sweepTick } from "./watchSweep.js";
import { finishWatchTick, fireOnUnreadRegister } from "./watchTickTail.js";

/** Milliseconds in one minute. */
const MS_PER_MINUTE = 60_000;

/** Where this verb's own arguments start in `process.argv`: `[node, cli, claude, watch, …]`, so FOUR. */
const VERB_ARG_OFFSET = 4;

/** How many characters of a fresh UUID name one run. The same length `listen arm` gives an arm id. */
const WATCH_ID_LENGTH = 8;

/**
 * Stamp the loop's own record, so its ABSENCE is a thing something can measure.
 *
 * Written at the START of every tick, and `watchSession.ts`'s header carries why: a tick legitimately
 * runs for minutes (one bounded refresh per due or refused store), so stamping at the end would make a slow
 * healthy tick read exactly like a stopped one for as long as it ran.
 *
 * **Neither `--once` nor `--dry-run` stamps it, and that is the contract rather than a shortcut.** The
 * record's one job is to answer "is a standing session keeping idle stores alive right now", and neither
 * mode can be. A `--once` run has already exited by the time anyone reads the record, and a `--dry-run`
 * writes nothing by definition. A record either of them left would be graded non-live a moment later, so
 * it adds no information and one more state a reader has to reason past. Only the indefinite loop —
 * which is the standing session — claims to be one.
 *
 * The `standing` decision lives HERE rather than at the call site, so the one place that knows what the
 * record means is the one place that decides whether to write it.
 *
 * @param intervalMs how far apart this loop's ticks are
 * @param nowIso this tick's instant, ISO-8601
 * @param standing whether this run is the indefinite loop, and so may claim to be a standing session
 * @param startedAtIso when this RUN began, ISO-8601 — unchanged across its ticks
 * @param watchId this run's own id
 * @param watchSessionJson where the record is written, in this home's runtime directory
 */
function stampWatchSession({
  intervalMs,
  nowIso,
  standing,
  startedAtIso,
  watchId,
  watchSessionJson,
}: {
  intervalMs: number;
  nowIso: string;
  standing: boolean;
  startedAtIso: string;
  watchId: string;
  watchSessionJson: string;
}): void {
  if (!standing) {
    return;
  }
  const session: ClaudeWatchSession = {
    // The checkout as this process's own argv spells it, which is what `ps` shows the gauge — never
    // `process.cwd()`, which is wherever the caller stood (`launchedCheckout`'s header has the counterexample).
    cwd: launchedCheckout({ argv: process.argv, fallback: process.cwd() }),
    intervalMs,
    lastTickStartedAtIso: nowIso,
    pid: process.pid,
    startedAtIso,
    watchId,
  };
  writeJsonFile({ path: watchSessionJson, value: session });
}

/**
 * Touch every store the plan named, recording each one whose expiry the touch actually advanced.
 *
 * A store that refuses is REPORTED and the loop carries on to the next: one dead store must not stop the
 * others being kept alive, which is the whole reason a tick touches them as a set. A store with life left
 * beyond the CLI's refresh window runs nothing and records nothing, so it stays due and the next tick reads
 * it again — one keychain read, no process (`keepAliveTouch.ts`).
 *
 * @param accounts the configured plans, to resolve an alias to its store
 * @param keepAliveJson where the touch record is written, in this home's runtime directory — undefined when
 *   the runtime directory could not be resolved this tick, which the tick has already reported
 * @param plan what this tick decided
 * @param touches what was known about when each store was last refreshed
 * @returns the stores that refused, each with its reason
 */
function performTouches({
  accounts,
  keepAliveJson,
  plan,
  touches,
}: {
  accounts: readonly ClaudeAccount[];
  keepAliveJson: string | undefined;
  plan: WatchTickPlan;
  touches: readonly StoreTouch[];
}): readonly string[] {
  let recorded: readonly StoreTouch[] = touches;
  const refusals: string[] = [];
  const deps = repairSeams({ deps: undefined });
  for (const alias of plan.touch) {
    const account = accounts.find((candidate) => candidate.alias === alias)!;
    const result = touchOneStore({ account, deps });
    if (result.kind === "refreshed") {
      recorded = recordStoreTouch({ alias, nowIso: deps.nowIso(), touches: recorded });
    }
    const problem = touchProblemLine({ result });
    if (problem !== undefined) {
      refusals.push(problem);
    }
  }
  if (recorded !== touches && keepAliveJson !== undefined) {
    writeJsonFile({ path: keepAliveJson, value: { touches: recorded } });
  }
  return refusals;
}

/**
 * Perform everything a tick WRITES, in the one order the guards assume.
 *
 * The order is the contract rather than a convenience: the touches run first, so a store the tick is
 * about to rotate onto has already been refreshed; the swap runs next, so the record it produces
 * describes what actually happened; and the record is written last, so a failed swap leaves the previous
 * state standing rather than a claim the fleet moved. `--dry-run` performs none of them, which is what
 * lets each guard be proven against real stores before it is trusted with them.
 *
 * The record is ONE compare-and-set against the revision this tick read, never retried (`./watchRecord.ts`). A
 * tick whose read failed, or whose write lost the race, keeps the touches it already made — their safety was
 * established on their own — and recommends no rotation, because nothing it would say was recorded.
 *
 * @param accounts the configured plans
 * @param activeOrganizationId the organisation the ACTIVE credential belongs to, when the provider named it
 * @param dryRun whether this tick writes nothing at all
 * @param home the Slopweaver home whose store holds the watch state
 * @param identities every store's account, as this tick's probes found them
 * @param keepAliveJson where the touch record is written, undefined when the runtime directory is unavailable
 * @param nowIso this tick's instant, ISO-8601
 * @param plan what this tick decided
 * @param state the rotation record as this tick read it
 * @param stateRead the start-of-tick read, whose revision the write pins to
 * @param statePort where the watch state is written
 * @param touches when each store was last refreshed
 * @returns the stores that refused a refresh, what the swap did when one ran, and the state failure when there was one
 */
async function performTick({
  accounts,
  dryRun,
  home,
  identities,
  keepAliveJson,
  nowIso,
  plan,
  state,
  stateRead,
  statePort,
  touches,
}: {
  accounts: readonly ClaudeAccount[];
  dryRun: boolean;
  home: string;
  identities: readonly ClaudeStoreIdentity[];
  keepAliveJson: string | undefined;
  nowIso: string;
  plan: WatchTickPlan;
  state: ClaudeRotationState;
  stateRead: WatchStateRead;
  statePort: ClaudeWatchStatePort;
  touches: readonly StoreTouch[];
}): Promise<{ refusals: readonly string[]; rotation?: ClaudeRotation; stateFailure?: ClaudeWatchStateError }> {
  if (dryRun) {
    return { refusals: [], ...(stateRead.failure === undefined ? {} : { stateFailure: stateRead.failure }) };
  }
  const refusals = performTouches({ accounts, keepAliveJson, plan, touches });
  if (stateRead.failure !== undefined || stateRead.revision === undefined) {
    return { refusals, ...(stateRead.failure === undefined ? {} : { stateFailure: stateRead.failure }) };
  }
  const rotation = observeRotationRecommendation({ plan });
  const document = nextWatchState({ identities, nowIso, plan, state, ...(rotation === undefined ? {} : { rotation }) });
  const written = await statePort.compareAndSet({ document, expectedRevision: stateRead.revision, home });
  if (written.isErr()) {
    return { refusals, stateFailure: written.error };
  }
  return { refusals, ...(rotation === undefined ? {} : { rotation }) };
}

/**
 * Resolve this tick's runtime records, stamp the loop's own, and read when each store was last touched.
 *
 * Never the home instead: both records are process-lifetime state, and losing them for a tick is safe
 * (`claudeWatchRuntimePaths`), so a runtime directory that cannot be resolved costs this tick its touch record
 * and its stamp, and says so in one line.
 *
 * @param home the Slopweaver home whose runtime directory holds both records
 * @param stamp everything the loop's own record carries but its path
 * @returns where the touch record is written (undefined when unresolvable), the line saying why it is not, and
 *   the touches recorded so far
 */
function openWatchRuntime({
  home,
  stamp,
}: {
  home: string;
  stamp: Omit<Parameters<typeof stampWatchSession>[0], "watchSessionJson">;
}): { keepAliveJson: string | undefined; lines: readonly string[]; touches: readonly StoreTouch[] } {
  const runtime = claudeWatchRuntimePaths({ home });
  if (runtime.isErr()) {
    return {
      keepAliveJson: undefined,
      lines: [
        `claude watch: ${runtime.error.message} — this tick reads no keep-alive record, so every store is due for consideration, and writes neither the touch record nor this loop's own`,
      ],
      touches: [],
    };
  }
  const { keepAliveJson, watchSessionJson } = runtime.value;
  stampWatchSession({ ...stamp, watchSessionJson });
  return { keepAliveJson, lines: [], touches: parseStoreTouches({ value: readJsonFile({ path: keepAliveJson }) }) };
}

/**
 * Run one tick: read every gauge, touch what is due, and report what the fleet would do.
 *
 * @param accounts the configured plans
 * @param monthly the unpaused monthly-spend plans, judged on their recorded spend and never probed
 * @param home the Slopweaver home the rotation record lives under, and whose runtime directory holds the
 *   touch record and this loop's own
 * @param drawdownPort where the drawdown journal is read and written
 * @param dryRun whether to report the tick without touching anything at all
 * @param intervalMs how often this loop ticks, which is its worst case for noticing a wall
 * @param standing whether this run is the indefinite loop, and therefore may claim to be a standing session
 * @param startedAtIso when this RUN began, for the loop's own record
 * @param statePort where the watch's state is read at the start of the tick and written at its end
 * @param thresholds the install's Claude thresholds, off the same register read as `accounts`
 * @param watchId this run's own id, for the loop's own record
 * @param wantsJson whether to emit the machine document instead of the human lines
 * @returns whether the tick was degraded — its watch state unread or unwritten
 */
async function runTick({
  accounts,
  drawdownPort,
  dryRun,
  home,
  intervalMs,
  monthly,
  standing,
  startedAtIso,
  statePort,
  thresholds,
  watchId,
  wantsJson,
  once,
}: {
  accounts: readonly ClaudeAccount[];
  drawdownPort: ClaudeDrawdownJournalPort;
  dryRun: boolean;
  home: string;
  intervalMs: number;
  monthly: readonly ClaudeAccount[];
  standing: boolean;
  startedAtIso: string;
  statePort: ClaudeWatchStatePort;
  thresholds: ClaudeThresholds;
  watchId: string;
  wantsJson: boolean;
  once: boolean;
}): Promise<{ degraded: boolean }> {
  const nowIso = new Date().toISOString();
  const runtime = openWatchRuntime({ home, stamp: { intervalMs, nowIso, standing, startedAtIso, watchId } });
  const stateRead = await readWatchState({ dryRun, home, port: statePort });
  const tickInput = { accounts, dryRun, home, monthly, nowIso, previous: stateRead.previous, thresholds };
  const swept = await sweepTick({ ...tickInput, touches: runtime.touches });
  const io = { home, keepAliveJson: runtime.keepAliveJson, nowIso, stateRead, statePort };
  const { refusals, rotation, stateFailure } = await performTick({ ...swept, ...io, accounts, dryRun });
  const { identityAlarms, outcomes, plan } = swept;
  const refused = [...runtime.lines, ...swept.repairLines, ...refusals];
  const said = { accounts, dryRun, identityAlarms, intervalMs, nowIso, outcomes, plan, refusals: refused, wantsJson };
  reportTick({
    ...said,
    ...(rotation === undefined ? {} : { rotation }),
    ...(stateFailure === undefined ? {} : { stateFailure }),
  });
  const tail = { drawdownPort, dryRun, gauges: swept.gauges, home, nowIso, once, probes: swept.probes, wantsJson };
  await finishWatchTick(tail);
  return { degraded: stateFailure !== undefined };
}

/**
 * Print one tick: the machine document or the human lines on stdout, and every problem on stderr.
 *
 * Split from the deciding half so a tick's branchiness lives where the branches mean something. Nothing here
 * decides anything; it reads what the tick concluded and says it.
 *
 * @param accounts the configured plans, to read each store's remaining life
 * @param dryRun whether this tick reported without touching anything
 * @param identityAlarms each store holding the wrong or a shared account, in `signin --status`'s words
 * @param intervalMs how often this loop ticks, which is its worst case for noticing a wall
 * @param nowIso this tick's instant, ISO-8601
 * @param outcomes each store's reading, or the reason there was none
 * @param plan what this tick decided
 * @param refusals the stores that would not accept a refresh
 * @param rotation what the swap did, when one ran
 * @param stateFailure why the watch's state could not be read or written, when it could not — the tick then reports
 *   the plan with its recommendation withheld, since nothing it would recommend was recorded (`./watchRecord.ts`)
 * @param wantsJson whether to emit the machine document instead of the human lines
 * @returns nothing
 */
function reportTick({
  accounts,
  dryRun,
  identityAlarms,
  intervalMs,
  nowIso,
  outcomes,
  plan: decided,
  refusals: tickRefusals,
  rotation,
  stateFailure,
  wantsJson,
}: {
  accounts: readonly ClaudeAccount[];
  dryRun: boolean;
  identityAlarms: readonly string[];
  intervalMs: number;
  nowIso: string;
  outcomes: readonly ClaudeGaugeOutcome[];
  plan: WatchTickPlan;
  refusals: readonly string[];
  rotation?: ClaudeRotation;
  stateFailure?: ClaudeWatchStateError;
  wantsJson: boolean;
}): void {
  const plan = stateFailure === undefined ? decided : planWithoutRecommendation({ plan: decided });
  const stateLines = stateFailure === undefined ? [] : [watchStateFailureLine({ failure: stateFailure })];
  const refusals = [...stateLines, ...tickRefusals];
  // No `swapMs`: nothing is performed any more, so the swap leg stays UNMEASURED rather than zero. A zero
  // would read as an instant recovery, which is the opposite of what a retired mechanism means.
  const eta = recoveryEta({ intervalMs });
  const lives = storeLives({ accounts });
  if (wantsJson) {
    logger.out({ line: JSON.stringify(watchTickDocument({ dryRun, eta, lives, nowIso, plan })) });
  } else {
    for (const line of renderWatchLines({ dryRun, eta, lives, nowIso, plan })) {
      logger.out({ line });
    }
  }
  // The identity alarms lead: a store spending the wrong account outranks every other line a tick can print.
  const problems = [
    ...identityAlarms,
    ...outcomes.flatMap((outcome) => (outcome.problem === undefined ? [] : [`${outcome.alias}: ${outcome.problem}`])),
  ];
  for (const msg of [...problems, ...refusals, ...rotationLines(rotation === undefined ? {} : { rotation })]) {
    logger.error({ msg });
  }
}

/**
 * Watch every configured plan, keeping their stores alive and reporting what the fleet would do.
 *
 * @param argv the FULL process argv — the router passes it whole
 * @returns the process exit code
 */
async function runClaudeWatch(argv: readonly string[]): Promise<number> {
  const args = parseClaudeWatchArgs({ rest: argv.slice(VERB_ARG_OFFSET) });
  if (args.isErr()) {
    logger.error({ msg: `claude watch: ${args.error.join("; ")}` });
    return EXIT_USAGE;
  }
  const { dryRun, intervalMinutes: interval, once, wait, wantsJson } = args.value;
  const home = slopweaverHome();
  // Admission comes before every read of the configuration and every write, so a refused or queued start
  // leaves no trace: no watch id, no stamped record, no touched store. `./watchAdmission.ts` carries why it
  // is a snapshot check and not a fence.
  if (!dryRun && !(await admitClaudeWatch({ home, wait }))) {
    return EXIT_ERROR;
  }
  // A released `--wait` start runs the loop as a foreground child WITHOUT the flag, so no ticking watch
  // ever carries `--wait` — `./watchAdmission.ts`'s `releasedWatchCommand` has the counterexample.
  if (wait) {
    return runReleasedWatch();
  }
  // A watch is the fleet's own standing probe, so its subject is the plans the fleet may SPEND: `./watchPlans.ts`
  // drops a paused one and hands back the line naming what it is out for, said once here rather than
  // re-probed every interval forever.
  const port = planRegisterPort();
  const opening = await watchPlans({ home, port });
  if (opening.isErr()) {
    logger.error({ msg: `claude watch: ${opening.error.message}` });
    // The watch cannot tick, and the register card is how they hear why (`./watchTickTail.ts`).
    await fireOnUnreadRegister({ dryRun, home });
    return EXIT_ERROR;
  }
  for (const msg of watchOpeningLines({ interval, once, plans: opening.value })) {
    logger.error({ msg });
  }
  return watchLoop({
    dryRun,
    home,
    intervalMs: interval * MS_PER_MINUTE,
    once,
    plans: opening.value,
    ports: { drawdown: claudeDrawdownJournalPort(), plans: port, state: claudeWatchStatePort() },
    wantsJson,
  });
}

/**
 * A one-shot run's exit code. A standing loop carries on to its next tick; a one-shot run has no next tick, so a
 * degraded one says so.
 *
 * @param degraded whether its tick could not read or write the watch's state
 * @returns `EXIT_ERROR` for a degraded tick, else `EXIT_OK`
 */
function oneShotExit({ degraded }: { degraded: boolean }): number {
  return degraded ? EXIT_ERROR : EXIT_OK;
}

/**
 * The watch's own loop: tick, then — unless it is a one-shot run — pause and re-read the register, so a plan
 * resumed mid-run is probed again (`./watchPlans.ts`).
 *
 * @param plans the plans the opening read resolved
 * @param intervalMs how long to pause between ticks
 * @param ports where every re-read between ticks reads the plan register, and where every tick reads and writes the
 *   watch's state and the drawdown journal — one of each for the whole run
 * @returns the process exit code, once a one-shot run has ticked — an error when its tick was degraded
 */
async function watchLoop({
  dryRun,
  home,
  intervalMs,
  once,
  plans: opening,
  ports,
  wantsJson,
}: {
  dryRun: boolean;
  home: string;
  intervalMs: number;
  once: boolean;
  plans: ClaudeWatchPlans;
  ports: { plans: PlanRegisterPort; state: ClaudeWatchStatePort; drawdown: ClaudeDrawdownJournalPort };
  wantsJson: boolean;
}): Promise<number> {
  let plans = opening;
  const watchId = randomUUID().slice(0, WATCH_ID_LENGTH);
  const startedAtIso = new Date().toISOString();
  let readable = true;
  for (;;) {
    let degraded = false;
    if (readable) {
      ({ degraded } = await runTick({
        accounts: plans.live,
        drawdownPort: ports.drawdown,
        dryRun,
        home,
        intervalMs,
        monthly: plans.monthly,
        once,
        standing: !once && !dryRun,
        startedAtIso,
        statePort: ports.state,
        thresholds: plans.thresholds,
        watchId,
        wantsJson,
      }));
    }
    if (once) {
      return oneShotExit({ degraded });
    }
    // Waits between ticks on an ordinary timer, so the owner's Ctrl-C interrupts it like any other.
    await setTimeout(intervalMs);
    const next = await rereadWatchPlans({ home, port: ports.plans, previous: plans });
    for (const msg of next.lines) {
      logger.error({ msg });
    }
    ({ plans, readable } = next);
    if (!readable) {
      await fireOnUnreadRegister({ dryRun, home });
    }
  }
}

export const claudeWatchCommand = defineCommand({ run: runClaudeWatch });
