/**
 * The frame one `turn status` push renders: the `--tier` it was told, the store facts it reads, what the worker
 * is doing this minute, and the exact checklist advance those come to. `./status.ts` gates the push and lands it.
 */
import { err, ok, type Result } from "../../../lib/result.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { checkpointCardLine } from "../../../live/turn/checkpointStore.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { activityWindowStart, progressChecklistSteps } from "../../../live/turn/progressCard.js";
import { type ProgressLog, type ProgressTimelineEvent, readProgressLog } from "../../../live/turn/progressLog.js";
import { turnTaskLabel } from "../../../live/turn/taskLabel.js";
import type { ExecutionTier } from "../../../live/turn/tier.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";
import { latestWorkerActivity } from "../../../live/turn/workerLog.js";
import { cardAuthorLabel } from "./cardGates.js";
import { budgetWarned } from "./dispatchBudget.js";
import type { LiveChecklistUpdatePlan } from "./sweepCard.js";

/** The tiers `turn status` may advance a checklist for — every tier, since every tier has a session in it. */
type TurnStatusTier = ExecutionTier;

/**
 * Validate the `--tier` flag. Defaults to `inline` — the common case, an inline turn pushing its own update.
 *
 * @param raw the flag's raw string value, or `undefined` when it was not given
 * @returns the accepted tier, or the exact reason an unrecognised or unsupported value was refused
 */
export function turnStatusTierFromFlag({
  raw,
}: {
  raw: string | undefined;
}): { readonly tier: TurnStatusTier } | { readonly error: string } {
  if (raw === undefined) {
    return { tier: "inline" };
  }
  if (raw === "inline" || raw === "read-only-subagent" || raw === "fresh-visible-session") {
    return { tier: raw };
  }
  return {
    error: `--tier must be \`inline\`, \`read-only-subagent\` or \`fresh-visible-session\`, but got \`${raw}\``,
  };
}

/**
 * The exact checklist advance one self-reported status push makes. Pure and total — given the same inputs
 * this emits the same frame forever, which is what makes it assertable without a Slack transport anywhere
 * near it.
 *
 * Renders the WHOLE loop, not one replaced line: the meter, the question, the declared plan with only the
 * live step expanded, and every phase below the fold (`progressChecklistSteps`). Every finding stays on the
 * card, so one told "thread read (47 msgs, 12 PRs named)" three minutes earlier still shows it.
 *
 * `tier` does not pick a step LIST — the plan and stages come from the worker rather than from a fixed
 * per-tier vocabulary. It is still taken and still validated because it is the flag a
 * dispatched worker passes to say which lane it is in, and silently ignoring a flag a caller typed is worse
 * than reading it.
 *
 * @param askIdentity the exact ask whose checklist this advances
 * @param nowDetail the mechanical `now:` line for the running step, when one could be derived
 * @param question the ask's own question, from its brief — what {@link turnTaskLabel} labels the task with
 * @param timeline every stage, plan and review round so far, in order, INCLUDING what this push declares
 * @param started the capture-time checklist's own `turnId`/`workingTs`
 * @param resuming the checkpoint sentence, when this turn is picking up an earlier generation's work
 * @param warned whether the loop's sweep has raised a budget warn on this dispatch
 * @returns the exact `advanceWorking` call to make
 */
export function turnStatusPlan({
  askIdentity,
  nowDetail,
  question,
  resuming,
  started,
  timeline,
  warned = false,
}: {
  askIdentity: { readonly channel: string };
  nowDetail: string | undefined;
  question: string;
  resuming?: string | undefined;
  started: { readonly workingTs: string };
  timeline: readonly ProgressTimelineEvent[];
  warned?: boolean;
}): LiveChecklistUpdatePlan {
  return {
    posted: { channel: askIdentity.channel, ts: started.workingTs },
    steps: progressChecklistSteps({ finished: false, nowDetail, question, resuming, timeline, warned }),
    task: turnTaskLabel({ question }),
  };
}

/**
 * What the worker is doing this minute, counted from the SAME window `turn watch` and the sweep read — the
 * first stage, else the ask's own instant (`activityWindowStart`). A plan is not that start: counting from it
 * here while the ticker counts from the first stage made one card's tool-call count jump between writers.
 *
 * A worker session's transcript is append-only from boot, so counting from the session instead would fold in
 * whatever it did before this ask arrived.
 *
 * @param askTs the asking message's Slack timestamp, the window when no stage has been declared
 * @param nowIso the push's instant
 * @param sessionId this process's own visible-session id — `turn status` runs INSIDE the worker, so its own
 *   session names the command log to read; the dispatch record cannot supply it, holding cmux locators only
 * @param timeline the turn's timeline, including this push
 * @returns the worker's current activity
 */
export function pushActivity({
  askTs,
  nowIso,
  sessionId,
  timeline,
}: {
  askTs: string;
  nowIso: string;
  sessionId: string;
  timeline: readonly ProgressTimelineEvent[];
}): ReturnType<typeof latestWorkerActivity> {
  const firstStageIso = timeline.find((event) => event.kind === "stage")?.tsIso;
  const sinceIso = activityWindowStart({ askTs, firstStageIso, nowIso });
  return latestWorkerActivity({ cwd: process.cwd(), sessionId, sinceIso });
}

/** The store facts one status push renders from. */
interface StatusStoreFacts {
  readonly log: ProgressLog;
  readonly modelId: string;
  readonly resuming: string | undefined;
  readonly warned: boolean;
}

/**
 * Read every store fact one push renders from: the progress log, the card's author, the resuming line and the
 * warn. Asked on every push rather than once at dispatch: this verb runs many times across one turn, and a session
 * that inherited a dead one's draft must say so on every write.
 *
 * @param askIdentity the ask whose card this edits
 * @param home the resolved state home
 * @param modelOverride the caller's own `--model`, when passed
 * @param nowIso the push's instant
 * @param stores the turn stores
 * @param supervisor the visible session making this push
 * @returns the facts, or the first store's refusal
 */
export async function statusStoreFacts({
  askIdentity,
  home,
  modelOverride,
  nowIso,
  stores,
  supervisor,
}: {
  askIdentity: AskIdentity;
  home: string;
  modelOverride: string | undefined;
  nowIso: string;
  stores: TurnStores;
  supervisor: Parameters<typeof cardAuthorLabel>[0]["supervisor"];
}): Promise<Result<StatusStoreFacts, TurnStoreError>> {
  const log = await readProgressLog({ askIdentity, home, turnRecords: stores.turnRecords });
  if (log.isErr()) {
    return err(log.error);
  }
  const modelId = await cardAuthorLabel({ askIdentity, home, modelOverride, stores, supervisor });
  if (modelId.isErr()) {
    return err(modelId.error);
  }
  const resuming = await checkpointCardLine({ askIdentity, home, stores });
  if (resuming.isErr()) {
    return err(resuming.error);
  }
  const warned = await budgetWarned({ askIdentity, home, nowIso, stores });
  if (warned.isErr()) {
    return err(warned.error);
  }
  return ok({ log: log.value, modelId: modelId.value, resuming: resuming.value, warned: warned.value });
}
