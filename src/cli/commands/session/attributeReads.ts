/**
 * Every read `session attribute` makes, behind one injectable interface, and the order it makes them in: the
 * transcript corpus, the Codex pass ledger, the session ledger (row and plan only), each description-review
 * snapshot's preparer (worktree and row only), and the plan register with each Codex store's rollout NAMES (plan
 * only). A read that fails stops the verb; a read that worked but could not see everything adds a coverage gap.
 */
import { basename, dirname } from "node:path";

import type { IngestError } from "#lib/ingestError.js";
import type { Logger } from "#lib/logger.js";
import { err, ok, type Result } from "#lib/result.js";

import type { LedgerScan } from "../../../codex/ledgerStore.js";
import type { ThreadPlanLookup } from "../../../codex/threadPlanLookup.js";
import type { CodexArtifactRecord } from "../../../codex/types.js";
import { preparationsDirectory } from "../../../outbound/github/descriptionReviewStore.js";
import type { PlanRegisterError } from "../../../plans/errors.js";
import type { RegisteredPlan } from "../../../plans/types.js";
import { buildSessionAttribution, passInWindow, type SessionAttributionReport } from "../../../sessions/attribution.js";
import { type AttributionError, AttributionErrors } from "../../../sessions/attributionErrors.js";
import { type SnapshotPreparer, type SpawnedSeat, spawnedSeatsOf } from "../../../sessions/attributionPlace.js";
import type { AttributionCoverage } from "../../../sessions/attributionRender.js";
import { parseSessionLog } from "../../../sessions/session.js";
import type { SpendScan } from "../../../sessions/spendStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import type { AttributeRequest } from "./attributeRequest.js";

/** Milliseconds in a day: the transcript walk opens files modified up to a day before the window, as `session spend`'s. */
const DAY_MS = 86_400_000;

/** Every read `session attribute` performs, injectable so the shell's decisions are testable without the machine's state. */
export interface SessionAttributeDeps {
  readonly log: Pick<Logger, "error" | "out">;
  readonly nowIso: () => string;
  readonly readTranscripts: (request: { projectsDir: string; sinceMs: number }) => Result<SpendScan>;
  readonly readLedger: (request: { home: string }) => Result<string>;
  readonly readPasses: (request: { orchestrationRoot: string }) => Result<LedgerScan, IngestError>;
  readonly readPlans: (request: { home: string }) => Promise<Result<readonly RegisteredPlan[], PlanRegisterError>>;
  readonly lookupThreads: (request: {
    plans: readonly RegisteredPlan[];
    threadIds: ReadonlySet<string>;
  }) => ThreadPlanLookup;
  /**
   * The Claude session that prepared one description-review snapshot, or why none can be named; `undefined` when
   * the snapshot was reaped, so its own record is gone.
   */
  readonly readPreparer: (request: { home: string; preparationId: string }) => Result<SnapshotPreparer | undefined>;
  /** Every stored description-review receipt's preparation id and who prepared it — what outlives a reaped snapshot. */
  readonly readReceiptPreparers: (request: { home: string }) => Result<ReadonlyMap<string, SnapshotPreparer>>;
}

/** What one shell step needs: the request, the reads, and the coverage it may add to. */
interface Step {
  readonly request: AttributeRequest;
  readonly deps: SessionAttributeDeps;
  readonly gaps: string[];
}

/** The seats the ledger spawned, or why it could not be read; only the row and plan axes read it. */
function spawnsOf({ request, deps, gaps }: Step): Result<readonly SpawnedSeat[], AttributionError> {
  if (request.axis === "worktree") {
    return ok([]);
  }
  const text = deps.readLedger({ home: request.home });
  if (text.isErr()) {
    return err(AttributionErrors.readFailed({ detail: text.error.join("; "), source: "the session ledger" }));
  }
  const log = parseSessionLog({ text: text.value });
  if (log.unreadable.length > 0) {
    gaps.push(`${String(log.unreadable.length)} session-ledger line(s) did not parse, so a seat may be missing`);
  }
  return ok(spawnedSeatsOf({ events: log.events }));
}

/** The in-window passes' thread ids. */
function threadIdsOf({ records }: { records: readonly CodexArtifactRecord[] }): ReadonlySet<string> {
  return new Set(
    records.flatMap((record) =>
      record.attempts.flatMap((attempt) => (attempt.threadId === null ? [] : [attempt.threadId])),
    ),
  );
}

/** Each in-window pass thread's Codex destination; read only for `--by plan`. */
async function threadPlansOf({
  step,
  records,
}: {
  step: Step;
  records: readonly CodexArtifactRecord[];
}): Promise<Result<ReadonlyMap<string, string>, AttributionError>> {
  if (step.request.axis !== "plan") {
    return ok(new Map());
  }
  const plans = await step.deps.readPlans({ home: step.request.home });
  if (plans.isErr()) {
    return err(AttributionErrors.readFailed({ detail: plans.error.message, source: "the plan register" }));
  }
  const lookup = step.deps.lookupThreads({ plans: plans.value, threadIds: threadIdsOf({ records }) });
  if (lookup.hiddenPlaces > 0) {
    step.gaps.push(
      `${String(lookup.hiddenPlaces)} place(s) in the Codex stores could not be listed, so a thread's plan may be missing`,
    );
  }
  if (lookup.ambiguous.length > 0) {
    step.gaps.push(`${String(lookup.ambiguous.length)} Codex thread(s) sit in more than one store`);
  }
  return ok(lookup.byThread);
}

/**
 * The preparer the receipts name for a preparation, the receipts read once on the first reaped snapshot; a failed
 * read is a gap, never a stop.
 */
function receiptPreparersOf({ step }: { step: Step }): (request: { preparationId: string }) => SnapshotPreparer {
  let read: Result<ReadonlyMap<string, SnapshotPreparer>> | undefined;
  return ({ preparationId }) => {
    if (read === undefined) {
      read = step.deps.readReceiptPreparers({ home: step.request.home });
      if (read.isErr()) {
        step.gaps.push(`the description-review receipts did not read (${read.error.join("; ")})`);
      }
    }
    const named = read.isOk() ? read.value.get(preparationId) : undefined;
    if (named === undefined) {
      return { unplaced: "its review snapshot was reaped and no receipt names who prepared it" };
    }
    return named;
  };
}

/** Each in-window description-review snapshot's preparer, keyed by the `repoRoot` its passes recorded. */
function snapshotSessionsOf({
  step,
  records,
}: {
  step: Step;
  records: readonly CodexArtifactRecord[];
}): ReadonlyMap<string, SnapshotPreparer> {
  const sessions = new Map<string, SnapshotPreparer>();
  if (step.request.axis === "plan") {
    return sessions;
  }
  const preparations = preparationsDirectory({ home: step.request.home });
  const fromReceipts = receiptPreparersOf({ step });
  let unread = 0;
  for (const root of new Set(records.map((record) => record.repoRoot))) {
    if (basename(root) !== "repo" || dirname(dirname(root)) !== preparations) {
      continue;
    }
    const preparationId = basename(dirname(root));
    const own = step.deps.readPreparer({ home: step.request.home, preparationId });
    if (own.isErr()) {
      unread += 1;
    }
    const preparer = own.isOk() ? own.value : { unplaced: "its review snapshot's record would not read" };
    if (preparer === undefined) {
      sessions.set(root, fromReceipts({ preparationId }));
    } else {
      sessions.set(root, preparer);
    }
  }
  if (unread > 0) {
    step.gaps.push(`${String(unread)} description-review snapshot record(s) exist and did not read`);
  }
  return sessions;
}

/**
 * Read everything the report needs and fold it, or the first read that failed.
 *
 * @param request the validated flags
 * @param deps the reads
 * @returns the report and what the read could not see
 */
export async function measureAttribution({
  request,
  deps,
}: {
  request: AttributeRequest;
  deps: SessionAttributeDeps;
}): Promise<
  Result<{ readonly report: SessionAttributionReport; readonly coverage: AttributionCoverage }, AttributionError>
> {
  const step: Step = { deps, gaps: [], request };
  const notes: string[] = [];
  const scanned = deps.readTranscripts({
    projectsDir: request.projectsDir,
    sinceMs: Date.parse(request.window.sinceIso) - DAY_MS,
  });
  if (scanned.isErr()) {
    return err(AttributionErrors.readFailed({ detail: scanned.error.join("; "), source: "the transcript corpus" }));
  }
  scanned.value.problems.forEach((problem) => step.gaps.push(`transcript: ${problem}`));
  const passes = deps.readPasses({ orchestrationRoot: stateHomePaths({ home: request.home }).orchestration });
  if (passes.isErr()) {
    return err(AttributionErrors.readFailed({ detail: passes.error.message, source: "the Codex pass ledger" }));
  }
  if (passes.value.unreadable > 0) {
    step.gaps.push(`${String(passes.value.unreadable)} Codex pass record(s) would not parse`);
  }
  if (passes.value.withoutSidecar > 0) {
    notes.push(
      `${String(passes.value.withoutSidecar)} Codex pass(es) predate the pass record and are counted nowhere — a window reaching back before the record existed undercounts passes`,
    );
  }
  const records = passes.value.records.filter((record) => passInWindow({ record, window: request.window }));
  const spawns = spawnsOf(step);
  if (spawns.isErr()) {
    return err(spawns.error);
  }
  const threadPlans = await threadPlansOf({ records, step });
  if (threadPlans.isErr()) {
    return err(threadPlans.error);
  }
  const unreadableUsage = scanned.value.transcripts.reduce((sum, transcript) => sum + transcript.unreadable, 0);
  if (unreadableUsage > 0) {
    notes.push(`${String(unreadableUsage)} transcript line(s) mentioned usage and could not be read, so are in no row`);
  }
  const report = buildSessionAttribution({
    axis: request.axis,
    passRecords: records,
    snapshotSessions: snapshotSessionsOf({ records, step }),
    spawns: spawns.value,
    threadPlans: threadPlans.value,
    transcripts: scanned.value.transcripts,
    window: request.window,
  });
  return ok({ coverage: { gaps: step.gaps, notes }, report });
}
