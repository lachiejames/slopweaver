/**
 * What a dispatched turn's live card SAYS while its worker works — the one concern behind every writer that
 * touches that message, lifted out of `./dispatchSweep.ts` when that file passed the size ratchet.
 *
 * The seam is real rather than a size dodge. `./dispatchSweep.ts` answers "what state is each dispatched ask
 * in" — ready, working, phantom, past its lease — and its findings are for the loop session reading stdout.
 * This file answers "what does the person in the Slack thread see right now", which has its own sources, its
 * own preference order between them, and its own staleness probe. Two of its exports are used by writers
 * that are not the sweep at all (`./status.ts`'s self-report and `./watch.ts`'s ticker both advance through
 * `attemptChecklistAdvance` over a `LiveChecklistUpdatePlan`), which is the clearest sign it was never the
 * sweep's private business.
 *
 * ## Three sources for one line, best first
 *
 * The running step's detail comes from whichever of these speaks first, and the order is the whole design:
 *
 * 1. **The worker's own transcript** ({@link liveChecklistUpdatePlan}'s `workerDetail`), rendered by
 *    `../../../live/turn/progressCard.js`'s `nowLine` off `../../../live/turn/workerLog.js`. It names the
 *    tool AND its target, and the harness writes it rather than the model, so it cannot be forgotten
 *    mid-investigation.
 * 2. **The workspace's terminal screen** (`../../../live/turn/liveStatus.js`), a heuristic over free-form
 *    text with no grammar — the degraded path for a worker that never announced which session it is.
 * 3. **The staleness line**, which at least says when the turn was last heard from.
 *
 * The third — the staleness probe and its ticker clause — is `./sweepCardStale.ts`.
 *
 * Only the second can come from the sweep alone, which has no way to reach the first by itself: it runs in
 * the LOOP session, so the worker's own session id has to be recorded. `../../../live/turn/workerSessionStore.js`
 * is what closed that, and its header carries the measurement.
 */

import { err, ok, type Result } from "#lib/result.js";

import { doorLedgerPort } from "../../../admit/doorLedgerPort.js";
import { slackBotToken } from "../../../config.js";
import { makeSlackWriteTransport } from "../../../corpus/slack/writeApi.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import type { AskLifecycle } from "../../../live/ask/lifecycle.js";
import { readBrief } from "../../../live/turn/briefStore.js";
import { checkpointCardLine } from "../../../live/turn/checkpointStore.js";
import type { FreshDispatchRecord } from "../../../live/turn/dispatch.js";
import { liveStatusFromScreen, stalledDetail } from "../../../live/turn/liveStatus.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { liveChecklistAdvancer } from "../../../live/turn/poster.js";
import {
  activityWindowStart,
  liveLineOf,
  nowLine,
  progressChecklistSteps,
  turnClockLead,
} from "../../../live/turn/progressCard.js";
import {
  appendProgressLogEvent,
  type ProgressLog,
  type ProgressStageEvent,
  type ProgressTimelineEvent,
  readProgressLog,
} from "../../../live/turn/progressLog.js";
import type { TurnPoster, TurnProvenance } from "../../../live/turn/run.js";
import { turnTaskLabel } from "../../../live/turn/taskLabel.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";
import { latestWorkerActivity } from "../../../live/turn/workerLog.js";
import { currentGenerationWorkerSession } from "../../../live/turn/workerSessionStore.js";
import { dispatchedWorkerLabel } from "../../../supervisor/session.js";
import { chromeFromProfile, turnChromeFrom } from "../slack/wiring.js";
import { budgetWarned } from "./dispatchBudget.js";
import type { LiveScreenRead } from "./liveScreenRead.js";
import { ORPHAN_SILENCE_MS } from "./tickerOwner.js";

/**
 * The `now:` line rendered from the WORKER's own transcript, when that worker announced which visible
 * session it is — the same reading, through the same two functions, that `./watch.ts`'s ticker makes.
 *
 * This is what lets the sweep keep a card honest for a worker that never started the ticker. MEASURED on a real
 * ask: with only the screen scrape to work from, the sweep's four
 * pushes over nineteen minutes all carried the single character `─`, and the owner watched a card
 * that had not said anything for ten-plus minutes on a thread the owner was reading. The transcript was there the
 * whole time — once a ticker finally ran, the same source rendered `now: Bash (started 3m
 * ago) · 46 tool calls so far`. Reproduce both halves:
 *
 * ```bash
 * psql "$SLOPWEAVER_STORE_URL" -Atc "select convert_from(line, 'UTF8') from ledger_line where ledger = 'slack-progress' and stream = 'C0SYN000009-1789344513.735589' order by seq" | cut -c1-80
 * ```
 *
 * **It does not retire the ticker.** The sweep runs at the loop's own pace, which on that turn was a push
 * every 6.3–6.6 minutes — still past the five-minute bound `staleCardLine` judges a card by. The ticker is
 * the cadence and this is the floor under it.
 *
 * @param askIdentity the ask whose worker this reads
 * @param home the resolved state home
 * @param nowIso the current instant
 * @param stages the turn's declared stages — the first one dates this turn's own slice of the transcript
 * @param stores the turn stores the worker session is read from
 * @returns the rendered line, `undefined` when no current-generation worker session is recorded, or the refusal
 */
async function sweptWorkerDetail({
  askIdentity,
  home,
  nowIso,
  stages,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  nowIso: string;
  stages: readonly ProgressStageEvent[];
  stores: TurnStores;
}): Promise<Result<string | undefined, TurnStoreError>> {
  const recorded = await currentGenerationWorkerSession({ askIdentity, home, stores });
  if (recorded.isErr() || recorded.value === undefined) {
    return recorded.map(() => undefined);
  }
  const worker = recorded.value;
  // The same window `./watch.ts` reads — the first stage, else the ask's own instant — so the two writers
  // of one card never count a different slice of the same transcript.
  const sinceIso = activityWindowStart({ askTs: askIdentity.messageTs, firstStageIso: stages[0]?.tsIso, nowIso });
  const activity = latestWorkerActivity({ cwd: worker.cwd, sessionId: worker.sessionId, sinceIso });
  // A hung worker is not "still working": past the reap's own silence the clock says how long nothing moved.
  const turnClock = turnClockLead({
    askTs: askIdentity.messageTs,
    latestIso: activity.latest?.tsIso,
    nowIso,
    quietAfterMs: ORPHAN_SILENCE_MS,
  });
  return ok(nowLine({ callsSoFar: activity.callsSoFar, latest: activity.latest, nowIso, turnClock }));
}

/** Everything a swept card is rendered from that lives in the store. */
interface SweptCardInputs {
  readonly log: ProgressLog;
  readonly resuming: string | undefined;
  readonly warned: boolean;
  readonly workerDetail: string | undefined;
}

/**
 * Read every store fact one swept card renders from: the progress log, the resuming line, the warn and the
 * worker's own transcript line.
 *
 * @param entry the ask being swept
 * @param home the resolved state home
 * @param nowIso the current instant
 * @param stores the turn stores
 * @returns the inputs, or the first store's refusal
 */
async function sweptCardInputs({
  entry,
  home,
  nowIso,
  stores,
}: {
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<Result<SweptCardInputs, TurnStoreError>> {
  const log = await readProgressLog({ askIdentity: entry, home, turnRecords: stores.turnRecords });
  if (log.isErr()) {
    return err(log.error);
  }
  const resuming = await checkpointCardLine({ askIdentity: entry, home, stores });
  if (resuming.isErr()) {
    return err(resuming.error);
  }
  const warned = await budgetWarned({ askIdentity: entry, home, nowIso, stores });
  if (warned.isErr()) {
    return err(warned.error);
  }
  const workerDetail = await sweptWorkerDetail({ askIdentity: entry, home, nowIso, stages: log.value.stages, stores });
  if (workerDetail.isErr()) {
    return err(workerDetail.error);
  }
  return ok({ log: log.value, resuming: resuming.value, warned: warned.value, workerDetail: workerDetail.value });
}

/**
 * Push the checklist's in-flight step a genuinely live detail, sourced from the workspace's own screen —
 * the fix for the static "Investigate in a fresh visible session" a slow turn used to show for its whole
 * duration. Best-effort in every direction: no live detail on the screen, no recorded checklist ref, no bot
 * token, or an unreadable brief all mean "skip this tick, try again next sweep" rather than a refusal —
 * this is a courtesy update layered onto a sweep whose real job (readiness, lease expiry) already happened.
 * A store that cannot be read is a FAILED push, named, never a card rendered from records it could not see.
 *
 * @param entry the ask this dispatch is for — its `started` ref names the checklist message to advance
 * @param home the resolved state home
 * @param nowIso the current instant, for the staleness fallback
 * @param read this generation's live screen read (screen text + the dispatch record it came from)
 * @param stores the turn stores
 * @returns what the attempt did, or `undefined` when there was nothing worth pushing at all
 */
export async function pushLiveChecklistDetail({
  entry,
  home,
  nowIso,
  read,
  stores,
}: {
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  read: LiveScreenRead & { readonly record: FreshDispatchRecord };
  stores: TurnStores;
}): Promise<ChecklistAdvanceOutcome | undefined> {
  const started = entry.started;
  if (started === undefined) {
    return undefined;
  }
  const brief = readBrief({ path: read.record.briefPath });
  if (brief.isErr()) {
    return undefined;
  }
  const inputs = await sweptCardInputs({ entry, home, nowIso, stores });
  if (inputs.isErr()) {
    return { kind: "failed", reason: inputs.error.message };
  }
  const plan = liveChecklistUpdatePlan({
    entry,
    nowIso,
    question: brief.value.question,
    // The sweep and `./watch.ts` edit ONE message, so a sweep that did not know this turn had inherited a
    // dead session's work would overwrite the ticker's resuming line with a mechanical one every pass.
    resuming: inputs.value.resuming,
    screen: read.screen,
    timeline: inputs.value.log.timeline,
    warned: inputs.value.warned,
    workerDetail: inputs.value.workerDetail,
  });
  if (plan === undefined) {
    return undefined;
  }
  const botToken = slackBotToken({ home });
  if (botToken === undefined) {
    return undefined;
  }
  const stageCount = inputs.value.log.stages.length;
  return advanceAndRecord({ botToken, entry, home, nowIso, plan, read, stageCount, stores, turnId: started.turnId });
}

/**
 * Make one swept card edit and record it if it landed. Split from {@link pushLiveChecklistDetail} so that
 * function stays under this repo's line cap; the split is where the DECISION ends and the write begins.
 *
 * @param botToken the Slack bot token
 * @param entry the ask this dispatch is for
 * @param home the resolved state home
 * @param nowIso the current instant
 * @param plan the exact advance already decided
 * @param read this generation's live screen read
 * @param stageCount how many stages the turn has written, recorded beside the write
 * @param stores the turn stores the write is recorded in
 * @param turnId the id correlating this edit with its turn
 * @returns what the attempt did
 */
async function advanceAndRecord({
  botToken,
  entry,
  home,
  nowIso,
  plan,
  read,
  stageCount,
  stores,
  turnId,
}: {
  botToken: string;
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  plan: LiveChecklistUpdatePlan;
  read: LiveScreenRead & { readonly record: FreshDispatchRecord };
  stageCount: number;
  stores: TurnStores;
  turnId: string;
}): Promise<ChecklistAdvanceOutcome> {
  const advancer = workerAdvancer({ botToken, entry, home, record: read.record, stores, turnId });
  const outcome = await attemptChecklistAdvance({ advanceWorking: (p) => advancer.advanceWorking(p), plan });
  if (outcome.kind === "advanced") {
    // Recorded after the edit landed, like `./status.ts`'s own write — the staleness probe reads these, and
    // a write logged for a failed `chat.update` would score a frozen card as fresh.
    const recorded = await appendProgressLogEvent({
      askIdentity: entry,
      // The live line, not the last step: the loop's phases now sit after the outline, below the fold. A swept
      // plan is never finished nor blocked, so an outline step is always running — an honest `!`.
      event: { detail: liveLineOf({ steps: plan.steps })!, kind: "card-write", stageCount, tsIso: nowIso },
      home,
      turnRecords: stores.turnRecords,
    });
    if (recorded.isErr()) {
      return { kind: "failed", reason: `the card advanced but its write was not recorded: ${recorded.error.message}` };
    }
  }
  return outcome;
}

/**
 * The card writer a swept push edits through, signed by the dispatched WORKER. The worker wrote this work, so the
 * card must name the worker: `supervisorModelLabel` says "the supervisor session" whoever the session is, which on
 * every swept dispatch is false — the same mislabel `./status.ts` also carries, and the same resolver fixes both.
 *
 * @param botToken the Slack bot token the edit is made with
 * @param entry the ask whose card this edits
 * @param home the resolved state home
 * @param record the dispatch record naming the worker's session
 * @param stores the turn stores the advancer's lifecycle reads go through
 * @param turnId the id correlating this edit with its turn
 * @returns the advancer
 */
function workerAdvancer({
  botToken,
  entry,
  home,
  record,
  stores,
  turnId,
}: {
  botToken: string;
  entry: AskLifecycle;
  home: string;
  record: FreshDispatchRecord;
  stores: TurnStores;
  turnId: string;
}): ReturnType<typeof liveChecklistAdvancer> {
  const provenance: TurnProvenance = {
    modelId: dispatchedWorkerLabel({ host: record.session.host, workspaceRef: record.session.handle }),
    supervisor: { host: record.session.host, id: record.session.endpointHandle },
  };
  return liveChecklistAdvancer({
    askIdentity: entry,
    asks: stores.askLedgers.asks,
    doorLedger: doorLedgerPort(),
    home,
    provenance,
    transport: makeSlackWriteTransport({ home, token: botToken }),
    turnChrome: turnChromeFrom({ chrome: chromeFromProfile({ home }) }),
    turnId,
  });
}

/** What one live-checklist-advance attempt did. Never an exception a caller has to catch itself. */
export type ChecklistAdvanceOutcome =
  { readonly kind: "advanced" } | { readonly kind: "failed"; readonly reason: string };

/**
 * Attempt one live-checklist advance, turning a rejection into a typed outcome rather than a thrown error.
 *
 * This is a courtesy update layered onto a sweep whose real job (readiness, lease expiry) already ran for
 * this ask — a Slack failure pushing it must never abort the REST of the sweep's other entries. Before this
 * existed, an uncaught rejection here escaped `sweepOne` and could kill every ask still left in the loop.
 *
 * @param advanceWorking the real (or faked, in a test) Slack append call
 * @param plan the exact advance {@link liveChecklistUpdatePlan} already decided
 * @returns `"advanced"` on success, or `"failed"` with the rejection's reason — never a throw
 */
export async function attemptChecklistAdvance({
  advanceWorking,
  plan,
}: {
  advanceWorking: (plan: LiveChecklistUpdatePlan) => Promise<void>;
  plan: LiveChecklistUpdatePlan;
}): Promise<ChecklistAdvanceOutcome> {
  try {
    await advanceWorking(plan);
    return { kind: "advanced" };
  } catch (error) {
    return { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The exact arguments one `TurnPoster.advanceWorking` call needs — what a live-checklist plan produces. */
export type LiveChecklistUpdatePlan = Parameters<TurnPoster["advanceWorking"]>[0];

/**
 * The first candidate that says anything — the ordered-preference primitive {@link liveChecklistUpdatePlan}
 * picks its running detail with. Pure.
 *
 * Spelled as a function rather than a `??` chain because the chain IS the silent substitution
 * `.claude/rules/typescript-patterns.md` bans: three sources of decreasing quality, and which one spoke is
 * the thing a reader of that call site needs to see.
 *
 * @param candidates the sources in preference order, best first
 * @returns the first one carrying text, or `undefined` when none did
 */
function firstDetail({ candidates }: { candidates: readonly (string | undefined)[] }): string | undefined {
  return candidates.find((candidate) => candidate !== undefined && candidate.length > 0);
}

/**
 * What {@link pushLiveChecklistDetail} would push for one ask, or `undefined` when there is nothing worth
 * pushing. Pure and total — the DECISION half of that function, split out so it is testable without a real
 * screen, a real brief file, or a real Slack transport anywhere near it.
 *
 * @param entry the ask this dispatch is for — its `started` ref names the checklist message to advance
 * @param nowIso the current instant, for deciding whether the silence is long enough to report
 * @param question the ask's own question, from its brief — what {@link turnTaskLabel} labels the task with
 * @param screen the workspace's current screen text, from `readScreen`
 * @param timeline the turn's stages, plans and review rounds, from its own progress log
 * @param workerDetail the `now:` line rendered from the worker's OWN transcript, when it announced itself
 * @param warned whether this dispatch carries a budget warn, which the running step then shows
 * @returns the exact `advanceWorking` call to make, or `undefined` when there is no checklist ref to advance
 *   and no live or stalled detail worth showing
 */
export function liveChecklistUpdatePlan({
  entry,
  nowIso,
  question,
  resuming,
  screen,
  timeline,
  warned = false,
  workerDetail,
}: {
  entry: AskLifecycle;
  nowIso: string;
  question: string;
  resuming?: string | undefined;
  screen: string;
  timeline: readonly ProgressTimelineEvent[];
  warned?: boolean;
  workerDetail?: string | undefined;
}): LiveChecklistUpdatePlan | undefined {
  const started = entry.started;
  if (started === undefined) {
    return undefined;
  }
  // Three sources, best first, each absent case named rather than collapsed into a `??` chain.
  //
  // The TRANSCRIPT beats the screen whenever the worker has told us which session it is: it carries the tool
  // and its target (`now: Bash (started 3m ago) · 46 tool calls so far`) and is written by the harness rather
  // than by whatever text last landed on a terminal. The screen scrape is the degraded path for a worker that
  // never announced itself, and the staleness line is the honest floor under both.
  const runningDetail = firstDetail({
    candidates: [
      workerDetail,
      liveStatusFromScreen({ screen }),
      stalledDetail({ lastHeardIso: entry.lastEvent.tsIso, nowIso }),
    ],
  });
  if (runningDetail === undefined) {
    return undefined;
  }
  // The STAGES come from the turn's own progress log, never from this sweep. That matters: the sweep and
  // `./status.ts` both edit one message, so a sweep that rebuilt the card from its own two-step vocabulary
  // would erase every finding the worker had recorded — the reader would watch the trail vanish and reappear
  // depending on which writer got there last.
  return {
    posted: { channel: entry.channel, ts: started.workingTs },
    steps: progressChecklistSteps({ finished: false, nowDetail: runningDetail, question, resuming, timeline, warned }),
    task: turnTaskLabel({ question }),
  };
}
