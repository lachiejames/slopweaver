/*
 * One `turn watch` tick: read both logs, rewrite the card, and record the write if it landed. Split from
 * `./watch.ts` because that file sits at its line ratchet, and because the tick is where two of the card's
 * honesty rules live — a turn blocked on the owner keeps the hourglass `turn block` wrote, and the instant the
 * line is rendered at is handed back so the reap judges the very same silence.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskIdentity } from "../../../live/ask/identity.js";
import { checkpointCardLine } from "../../../live/turn/checkpointStore.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { progressChecklistSteps } from "../../../live/turn/progressCard.js";
import { appendProgressLogEvent, type ProgressLog, readProgressLog } from "../../../live/turn/progressLog.js";
import { turnTaskLabel } from "../../../live/turn/taskLabel.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";
import { budgetWarned } from "./dispatchBudget.js";
import { attemptChecklistAdvance, type LiveChecklistUpdatePlan } from "./sweepCard.js";
import { tickReading } from "./watchNowLine.js";

/** What one tick reports: the line it has to say for itself, and when the worker last made a tool call. */
export interface WatchTickOutcome {
  readonly latestActivityIso: string | undefined;
  readonly line: string;
  readonly ok: boolean;
}

/**
 * One tick, at `nowIso`.
 *
 * While the ask is blocked on the owner the tick writes NOTHING: `turn block` already put the hourglass step on the
 * card, `progressChecklistSteps` drops the `now:` line from a blocked step on purpose, and a running line
 * over it would tell the thread the turn is working when it is waiting on the owner. The worker's last activity
 * comes back out with the line because the reap needs it and the transcript is a whole-file read — and is
 * withheld after a failed write, which keeps the reap from firing over a card this tick could not correct.
 *
 * A store that cannot be read is a failed tick, exactly like a failed write: nothing is rewritten from records
 * the tick could not see, and no activity instant goes back, so the reap cannot fire over it.
 *
 * @param blockedOnHuman the ask is waiting on the owner, so the card is left as `turn block` wrote it
 * @param nowIso the tick's one instant — the line is rendered at it, and the caller's reap judges it too
 * @param stores the turn stores the logs are read from and the write is recorded in
 * @param watch the resolved watch's card, ask, home, worker session and card writer
 * @returns the tick's line, whether the card write landed, and the worker's last tool-call instant
 */
export async function watchTick({
  blockedOnHuman,
  nowIso,
  stores,
  watch,
}: {
  blockedOnHuman: boolean;
  nowIso: string;
  stores: TurnStores;
  watch: {
    readonly advancer: { readonly advanceWorking: (plan: LiveChecklistUpdatePlan) => Promise<void> };
    readonly askIdentity: AskIdentity;
    readonly home: string;
    readonly question: string;
    readonly sessionId: string;
    readonly workerCwd: string;
    readonly workingTs: string;
  };
}): Promise<WatchTickOutcome> {
  if (blockedOnHuman) {
    return { latestActivityIso: undefined, line: "blocked on the owner — the card keeps its hourglass", ok: true };
  }
  const facts = await tickFacts({ askIdentity: watch.askIdentity, home: watch.home, nowIso, stores });
  if (facts.isErr()) {
    return tickFailed({ line: `could not read the card's records — ${facts.error.message}` });
  }
  const { log, resuming, warned } = facts.value;
  const reading = await tickReading({ firstStageIso: log.stages[0]?.tsIso, nowIso, stores, watch });
  if (reading.isErr()) {
    return tickFailed({ line: `could not read the card's records — ${reading.error.message}` });
  }
  const { activity, detail } = reading.value;
  const steps = progressChecklistSteps({
    finished: false,
    nowDetail: detail,
    question: watch.question,
    resuming,
    timeline: log.timeline,
    warned,
  });
  const posted = { channel: watch.askIdentity.channel, ts: watch.workingTs };
  const outcome = await attemptChecklistAdvance({
    advanceWorking: (plan) => watch.advancer.advanceWorking(plan),
    plan: { posted, steps, task: turnTaskLabel({ question: watch.question }) },
  });
  if (outcome.kind === "failed") {
    return tickFailed({ line: `could not advance the card — ${outcome.reason}` });
  }
  const event = { detail, kind: "card-write" as const, stageCount: log.stages.length, tsIso: nowIso };
  const recorded = await appendProgressLogEvent({
    askIdentity: watch.askIdentity,
    event,
    home: watch.home,
    turnRecords: stores.turnRecords,
  });
  if (recorded.isErr()) {
    return tickFailed({ line: `the card advanced but its write was not recorded — ${recorded.error.message}` });
  }
  return { latestActivityIso: activity.latest?.tsIso, line: detail, ok: true };
}

/**
 * A tick that changed nothing the reap may judge: no activity instant goes back, so the caller's reap cannot fire —
 * the card still holds the previous tick's line, which may say working, and only a write that landed may be the last
 * one a reaped ticker leaves.
 *
 * @param line what the tick reports
 * @returns the failed outcome
 */
function tickFailed({ line }: { line: string }): WatchTickOutcome {
  return { latestActivityIso: undefined, line, ok: false };
}

/**
 * What one tick reads from the store, every tick and never once at start: the progress log, the resuming line (a
 * ticker a fresh session started over a dead one's work outlives the moment its first inherited draft is read
 * back) and the warn (a ticker outlives the moment the sweep raises it).
 *
 * @param askIdentity the ask whose card this is
 * @param home the resolved state home
 * @param nowIso the tick's instant
 * @param stores the turn stores
 * @returns the facts, or the first store's refusal
 */
async function tickFacts({
  askIdentity,
  home,
  nowIso,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<Result<{ log: ProgressLog; resuming: string | undefined; warned: boolean }, TurnStoreError>> {
  const log = await readProgressLog({ askIdentity, home, turnRecords: stores.turnRecords });
  if (log.isErr()) {
    return err(log.error);
  }
  const resuming = await checkpointCardLine({ askIdentity, home, stores });
  if (resuming.isErr()) {
    return err(resuming.error);
  }
  const warned = await budgetWarned({ askIdentity, home, nowIso, stores });
  if (warned.isErr()) {
    return err(warned.error);
  }
  return ok({ log: log.value, resuming: resuming.value, warned: warned.value });
}
