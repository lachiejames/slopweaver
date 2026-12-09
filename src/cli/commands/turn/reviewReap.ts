/**
 * The effectful half of releasing a reviewer: closing its session on the harness its record names
 * (`./sessionClose.ts`) and retiring its session-ledger row.
 *
 * Split out of `./review.ts` because it now has two callers of very different shapes — that verb's `--close`,
 * which releases a reviewer mid-ask under a hard liveness gate, and the ask's own terminal paths
 * (`./run.ts`'s posted answer, `./dispatchSweep.ts`'s finalised terminals), which release it because the ask
 * is over. `../../../live/turn/reviewRelease.ts` holds the pure decision and the reported line for both, and
 * its header carries the measured cost of leaving this to an instruction the worker was supposed to remember.
 */
import { dispatchSessionName } from "../../../cmux/planNames.js";
import { logger } from "../../../lib/logger.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import type { ReviewRecord } from "../../../live/turn/review.js";
import { reviewerReaping, reviewerReapLine } from "../../../live/turn/reviewRelease.js";
import { markReviewerReleased, readReviewRecord, type ReviewStores } from "../../../live/turn/reviewStore.js";
import { closeDispatchedSession } from "../../../live/turn/sessionLedger.js";
import { type RecordedSessionCloser, recordedSessionCloser } from "./sessionClose.js";

/** The wall-clock instant a release is stamped with, ISO 8601. */
export type ReviewerReleaseNow = () => string;

/** The closer a release tears its reviewer down with: the caller's, else the guarded harness its record names. */
function reviewerCloser({
  closeReviewer,
  home,
}: {
  closeReviewer: RecordedSessionCloser | undefined;
  home: string;
}): RecordedSessionCloser {
  if (closeReviewer !== undefined) {
    return closeReviewer;
  }
  return recordedSessionCloser({ home });
}

/** The production clock, sampled at the moment of the release. */
const releaseNowIso: ReviewerReleaseNow = () => new Date().toISOString();

/**
 * Close a reviewer's workspace when there is one to close, and retire its session-ledger row either way.
 *
 * The two halves are decided separately by the caller — a workspace cmux no longer lists has nothing to close
 * but still has an open ledger row, and leaving that row standing keeps the sweep naming a reviewer that does
 * not exist. A cmux failure is returned rather than thrown, and the ledger fold still runs, since an
 * unclosable workspace is exactly the case where the row most needs retiring.
 *
 * The record is stamped `releasedAt` either way, including when cmux refused: the point of the stamp is that
 * nothing tries this workspace again, and a workspace that could not be closed is the strongest case of all.
 *
 * @param closeWorkspace whether the reviewer's harness has a session left to tear down
 * @param home the state home the session ledger lives under
 * @param record the review whose reviewer is being released
 * @param closeReviewer how the session is torn down; omitted, through the guarded harness its record names
 * @param nowIso the clock the release is stamped from, sampled after the close; omitted, the wall clock
 * @param turnRecords the review port the `releasedAt` stamp is written through
 * @returns the close failure text (or the store's refusal to stamp the release), or `undefined` when there was
 *   nothing to close and the stamp landed
 */
export async function releaseReviewerWorkspace({
  closeWorkspace,
  home,
  record,
  closeReviewer,
  nowIso = releaseNowIso,
  turnRecords,
}: {
  closeWorkspace: boolean;
  home: string;
  record: ReviewRecord;
  closeReviewer?: RecordedSessionCloser;
  nowIso?: ReviewerReleaseNow;
  turnRecords: ReviewStores;
}): Promise<string | undefined> {
  let failure: string | undefined;
  if (closeWorkspace) {
    failure = await reviewerCloser({ closeReviewer, home })({ session: record.reviewer });
  }
  const tsIso = nowIso();
  closeDispatchedSession({
    home,
    // This round's reviewer, never the key: three earlier rounds of the same review are still running under
    // it, and an id-less close would retire their rows while their sessions lived on.
    sessionId: record.reviewer.sessionId,
    sessionKey: dispatchSessionName({ askChannel: record.channel, askMessageTs: record.messageTs, role: "review" }),
    tsIso,
    workspaceRef: record.reviewer.handle,
  });
  const stamped = await markReviewerReleased({ atIso: tsIso, home, record, turnRecords });
  if (stamped.isErr()) {
    const unstamped = `the release could not be recorded: ${stamped.error.message}`;
    return failure === undefined ? unstamped : `${failure}; ${unstamped}`;
  }
  return failure;
}

/**
 * Release the reviewer of an ask that has just reached a terminal outcome, and say so in one line.
 *
 * Never throws and never changes what its caller returns: the ask has already ended, and an unreleasable
 * workspace must not turn a posted answer or a finalised sweep into a failure. Reported rather than silent,
 * because a reviewer this could not close is exactly the one a person has to close by hand.
 *
 * @param askIdentity the ask that ended
 * @param home the resolved state home
 * @param terminal how the ask ended, in the words the reported line carries
 * @param turnRecords the review port the record is read and stamped through
 */
export async function reapAskReviewer({
  askIdentity,
  home,
  terminal,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  terminal: string;
  turnRecords: ReviewStores;
}): Promise<void> {
  const stored = await readReviewRecord({ askIdentity, home, turnRecords });
  if (stored.isErr()) {
    logger.error({ msg: `the ask's reviewer could not be looked up to release it: ${stored.error.message}` });
    return;
  }
  const reaping = reviewerReaping({ record: stored.value, terminal });
  if (reaping.kind === "nothing") {
    return;
  }
  let outcome: string | undefined;
  try {
    outcome = await releaseReviewerWorkspace({ closeWorkspace: true, home, record: reaping.record, turnRecords });
  } catch (error) {
    outcome = error instanceof Error ? error.message : String(error);
  }
  logger.out({ line: reviewerReapLine({ askIdentity, outcome, reaping }) });
}
