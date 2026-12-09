/**
 * The loop-breakage rows `turn review` owes the ledger — a round past the cap, a round that opens on a blank
 * page although the last one settled claims, a reviewer that died without writing a verdict, and a previous
 * round's reviewer whose verdict landed after the next round opened (archived here as well as recorded).
 *
 * Every row is composed by `../../../live/turn/reviewRounds.ts` or `../../../live/turn/review.ts` (pure) and
 * appended here (effect), with the one line whoever opened the round should see. None of these refuses
 * anything: a breakage row makes a pathology durable, and `turn review`'s own header says why blocking the
 * round would take the fix-and-re-review path away instead of the pathology.
 */
import { join } from "node:path";
import { parseReviewVerdictText } from "../../../admit/reviewVerdictFile.js";
import { logger } from "../../../lib/logger.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { CURRENT_VERDICT_FILE } from "../../../live/turn/checkpoint.js";
import { LOOP_BREAKAGE_FILE, recordLoopBreakage } from "../../../live/turn/loopBreakage.js";
import type { ReviewRecord } from "../../../live/turn/review.js";
import { ingestWaitingVerdict } from "../../../live/turn/reviewDrop.js";
import {
  lateReviewerVerdictBreakage,
  lateVerdictArchiveInstant,
  type ReviewPollTruth,
  reviewerDeathBreakage,
  verdictSpeaksForReviewer,
} from "../../../live/turn/reviewPoll.js";
import {
  type CarriedForward,
  carryStarvationBreakage,
  REVIEW_ROUND_CAP,
  roundCapBreakage,
} from "../../../live/turn/reviewRounds.js";
import { type ReviewStores, readReviewRecord, verdictArchiveNames } from "../../../live/turn/reviewStore.js";
import { askKeyOf } from "../../../live/turn/turnRecordStore.js";
import { stateHomePaths } from "../../../stateHome.js";

/**
 * Surface an ask that has run past {@link REVIEW_ROUND_CAP} — a line for whoever opened the round, and a
 * durable breakage row so the pathology outlives the terminal it was printed in.
 *
 * A no-op inside the cap. It never refuses the round: read `reviewRounds.ts` for why blocking one would take
 * the fix-and-re-review path away instead of taking the six rounds away.
 *
 * @param askIdentity the ask being reviewed again
 * @param home the resolved state home
 * @param round which round is opening, 1-based
 * @param now samples the instant the row is stamped with, only past the cap; the wall clock unless a test
 *   supplies its own
 */
export function recordRoundCap({
  askIdentity,
  home,
  round,
  now = () => new Date(),
}: {
  askIdentity: AskIdentity;
  home: string;
  round: number;
  now?: () => Date;
}): void {
  if (round <= REVIEW_ROUND_CAP) {
    return;
  }
  logger.out({
    line:
      `round ${String(round)} of review for this ask, past the cap of ${String(REVIEW_ROUND_CAP)} — this packet ` +
      "narrows what a NEW finding in scope the question never asked for is allowed to escalate to",
  });
  const written = recordLoopBreakage({
    breakage: roundCapBreakage({ askIdentity, atIso: now().toISOString(), round }),
    home,
  });
  if (written.written) {
    logger.out({ line: `recorded in ${join(stateHomePaths({ home }).ledgers, LOOP_BREAKAGE_FILE)}` });
  }
}

/**
 * Surface a round that opens on a blank page although the last round settled high-impact claims — a line for
 * whoever opened it, and the durable breakage row `reviewRounds.ts` says the starvation is owed.
 *
 * A no-op when the round carries anything, or when the last round settled nothing. Never refuses the round.
 *
 * @param askIdentity the ask being reviewed again
 * @param home the resolved state home
 * @param inherited what this round inherits
 * @param now samples the instant the row would be stamped with — asked before the starvation is judged, so
 *   even a round that owes no row samples it once; the wall clock unless a test supplies its own
 */
export function recordCarryStarvation({
  askIdentity,
  home,
  inherited,
  now = () => new Date(),
}: {
  askIdentity: AskIdentity;
  home: string;
  inherited: CarriedForward;
  now?: () => Date;
}): void {
  const breakage = carryStarvationBreakage({ askIdentity, atIso: now().toISOString(), inherited });
  if (breakage === undefined) {
    return;
  }
  logger.out({ line: `${breakage.error} — ${breakage.didInstead}` });
  const written = recordLoopBreakage({ breakage, home });
  if (written.written) {
    logger.out({ line: `recorded in ${join(stateHomePaths({ home }).ledgers, LOOP_BREAKAGE_FILE)}` });
  }
}

/**
 * Write the loop-breakage row a reviewer's death is owed, so the death leaves a durable trace instead of only
 * a line in whichever terminal happened to poll.
 *
 * Reported and ignored on failure, and never allowed to change what the poll reports: the caller is being
 * told its reviewer is gone, which is the more important half of this moment.
 *
 * @param home the state home the ledger lives under
 * @param record the review whose reviewer died
 * @param truth the phantom truth
 * @param now samples the instant the row is stamped with; the wall clock unless a test supplies its own
 */
export function recordReviewerDeath({
  home,
  record,
  truth,
  now = () => new Date(),
}: {
  home: string;
  record: ReviewRecord;
  truth: Extract<ReviewPollTruth, { kind: "phantom" }>;
  now?: () => Date;
}): void {
  const written = recordLoopBreakage({
    breakage: reviewerDeathBreakage({ atIso: now().toISOString(), record, truth }),
    home,
  });
  if (written.written) {
    logger.out({ line: `recorded in ${join(stateHomePaths({ home }).ledgers, LOOP_BREAKAGE_FILE)}` });
  }
}

/** The current verdict row, when it speaks for some reviewer OTHER than the one now recorded. */
interface ForeignVerdict {
  readonly text: string;
  readonly revision: number;
  readonly wroteIt: string;
}

/**
 * The ask's current stored verdict, when it is a PREVIOUS round's: ingest a waiting drop first, then judge the row.
 *
 * @param home the state home
 * @param record the review now standing
 * @param turnRecords the review port
 * @returns the foreign verdict's bytes, revision and writer, or `undefined` when the current verdict is absent,
 *   unreadable or this reviewer's own
 */
async function foreignCurrentVerdict({
  home,
  record,
  turnRecords,
}: {
  home: string;
  record: ReviewRecord;
  turnRecords: ReviewStores;
}): Promise<ForeignVerdict | undefined> {
  const ingested = await ingestWaitingVerdict({ askIdentity: record, home, turnRecords });
  if (ingested.isErr()) {
    throw new Error(ingested.error.message);
  }
  const stored = await turnRecords.reviews.readVerdict({
    askKey: askKeyOf({ identity: record }),
    fileName: CURRENT_VERDICT_FILE,
    home,
  });
  if (stored.isErr()) {
    throw new Error(stored.error.message);
  }
  if (stored.value === undefined) {
    return undefined;
  }
  const verdict = parseReviewVerdictText({ path: record.verdictPath, text: stored.value.document });
  if (
    verdict.isErr() ||
    verdictSpeaksForReviewer({ reviewerSession: record.reviewerSession, verdict: verdict.value })
  ) {
    return undefined;
  }
  return { revision: stored.value.revision, text: stored.value.document, wroteIt: verdict.value.reviewerSession };
}

/**
 * Archive a verdict a PREVIOUS round's reviewer wrote after this round opened, and write the breakage row it
 * is owed — the act a worker used to do by hand with `mv`, recording nothing (see `lateReviewerVerdictBreakage`).
 *
 * The recorded reviewer's own verdict is the answer the worker is waiting for, so only a current row that speaks for
 * some OTHER reviewer is archived, judged on the stored row at the revision read. The archive is ONE store move: in a
 * single transaction the current row is deleted AT THAT REVISION and its bytes inserted under the first free
 * `verdict-superseded-` name. So of two pollers judging the same late verdict exactly one moves it and the other finds
 * it moved; a row the recorded reviewer rewrote in between has moved too, so nothing is touched — never retried, never
 * the new verdict deleted; and when no archive name is free the move rolls back and the verdict still stands where it
 * was. There is no moment in which the bytes are in neither place. The breakage row is written only by the poller that
 * moved it; it is a file append outside the store, so a row that could not be written throws naming the archive, which
 * then holds the only record. Nothing here closes, presses or releases a workspace.
 *
 * `record` is whatever the poll read before its liveness I/O, so it can be a round already replaced: the record is
 * read again, and nothing moves unless it still names the same round, asked both before the judgement and after.
 *
 * @param home the state home the review and the ledger live under
 * @param record the review now standing
 * @param turnRecords the review port
 * @param now samples the instant the row is stamped with; the wall clock unless a test supplies its own
 * @returns the archive's store locator, or `undefined` when the verdict no longer needed moving
 */
export async function archiveLateReviewerVerdict({
  home,
  record,
  turnRecords,
  now = () => new Date(),
}: {
  home: string;
  record: ReviewRecord;
  turnRecords: ReviewStores;
  now?: () => Date;
}): Promise<string | undefined> {
  if (!(await stillStanding({ home, record, turnRecords }))) {
    return undefined;
  }
  const foreign = await foreignCurrentVerdict({ home, record, turnRecords });
  // Asked again AFTER the judgement: a round opening in between would make the current row that new round's own.
  if (foreign === undefined || !(await stillStanding({ home, record, turnRecords }))) {
    return undefined;
  }
  // Sampled before anything moves, so the row's instant is the moment the late verdict was found.
  const atIso = now().toISOString();
  const askKey = askKeyOf({ identity: record });
  const moved = await turnRecords.reviews.moveVerdict({
    askKey,
    expectedRevision: foreign.revision,
    fileName: CURRENT_VERDICT_FILE,
    home,
    toFileNames: verdictArchiveNames({ reviewer: foreign.wroteIt, spawnedAt: lateVerdictArchiveInstant({ record }) }),
  });
  if (moved.isErr()) {
    // Moved since it was judged: another poller archived it, or the recorded reviewer rewrote it. Either way not ours.
    if (moved.error.code === "TURN_RECORD_REVISION_CONFLICT") {
      return undefined;
    }
    throw new Error(
      `the late verdict was not archived and still stands as the current verdict: ${moved.error.message}`,
    );
  }
  const archivedPath = `store:slack-review-verdicts/${askKey}/${moved.value}`;
  const written = recordLateVerdictRow({ archivedPath, atIso, home, record, wroteIt: foreign.wroteIt });
  logger.out({
    line: `archived a late verdict from ${foreign.wroteIt}, a previous round's reviewer, as ${archivedPath}`,
  });
  if (written) {
    logger.out({ line: `recorded in ${join(stateHomePaths({ home }).ledgers, LOOP_BREAKAGE_FILE)}` });
  }
  return archivedPath;
}

/**
 * Write the moved verdict's breakage row, throwing naming the archive when it could not be: the move already
 * committed, so the archive is then the only record of the late verdict.
 *
 * @param archivedPath where the late verdict now lives
 * @param atIso the instant the row is stamped with, sampled before the move
 * @param home the state home the ledger lives under
 * @param record the review now standing
 * @param wroteIt the previous round's reviewer the verdict speaks for
 * @returns whether a row was newly written (a duplicate row is not)
 */
function recordLateVerdictRow({
  archivedPath,
  atIso,
  home,
  record,
  wroteIt,
}: {
  archivedPath: string;
  atIso: string;
  home: string;
  record: ReviewRecord;
  wroteIt: string;
}): boolean {
  const row = writeLateVerdictRow({ archivedPath, atIso, home, record, wroteIt });
  if (row.failure !== undefined) {
    throw new Error(
      `the late verdict was archived as ${archivedPath}, but its loop-breakage row was not written ` +
        `(${row.failure.why}) — the archive is the only record of it`,
      { cause: row.failure.cause },
    );
  }
  return row.written;
}

/**
 * Write the late verdict's loop-breakage row. A duplicate is not a failure — the row already stands — and a
 * throw out of the writer (its own failure report hitting a closed stderr) is a failed row too, never an escape
 * past the caller's refusal.
 *
 * @param archivedPath where the late verdict now lives
 * @param atIso the instant the row is stamped with, sampled before anything moved
 * @param home the state home the ledger lives under
 * @param record the review now standing
 * @param wroteIt the previous round's reviewer the verdict speaks for
 * @returns whether a row was written, and why not when that is a failure the caller must refuse on
 */
function writeLateVerdictRow({
  archivedPath,
  atIso,
  home,
  record,
  wroteIt,
}: {
  archivedPath: string;
  atIso: string;
  home: string;
  record: ReviewRecord;
  wroteIt: string;
}): { written: boolean; failure: { why: string; cause: unknown } | undefined } {
  try {
    const written = recordLoopBreakage({
      breakage: lateReviewerVerdictBreakage({ archivedPath, atIso, record, wroteIt }),
      home,
    });
    const failed = !written.written && written.kind !== "duplicate";
    return { failure: failed ? { cause: undefined, why: written.why } : undefined, written: written.written };
  } catch (cause) {
    // A fixed string, carried with the cause rather than read off it: describing an arbitrary throw can throw again.
    return { failure: { cause, why: "the loop-breakage writer threw" }, written: false };
  }
}

/**
 * Whether the stored review record still names the round `record` describes — same spawn, same reviewer session,
 * same verdict path.
 *
 * @param home the state home the review lives under
 * @param record the round the caller is about to judge a verdict against
 * @param turnRecords the review port
 * @returns `false` when the record is gone, unreadable, or now describes another round; a store that cannot be
 *   reached throws, which the poll reports and recovers from on its next read
 */
async function stillStanding({
  home,
  record,
  turnRecords,
}: {
  home: string;
  record: ReviewRecord;
  turnRecords: ReviewStores;
}): Promise<boolean> {
  const standing = await readReviewRecord({ askIdentity: record, home, turnRecords });
  if (standing.isErr()) {
    throw new Error(standing.error.message);
  }
  return (
    standing.value !== undefined &&
    standing.value.spawnedAt === record.spawnedAt &&
    standing.value.reviewerSession === record.reviewerSession &&
    standing.value.verdictPath === record.verdictPath
  );
}
