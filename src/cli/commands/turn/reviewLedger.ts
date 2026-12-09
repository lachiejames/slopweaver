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
import { randomUUID } from "node:crypto";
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
import { linkVerdictArchive, type ReviewStores, readReviewRecord } from "../../../live/turn/reviewStore.js";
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
 * some OTHER reviewer is archived, judged on the stored row at the revision read. The CLAIM comes first: a
 * compare-and-delete of the current row AT THAT REVISION, so of two pollers judging the same late verdict exactly one
 * wins it and the other archives nothing, and a row the recorded reviewer rewrote in between has moved, so the claim
 * conflicts and nothing is touched — never retried, never the new verdict deleted. Only the claimant inserts the
 * archive under a free `verdict-superseded-` name and then writes the breakage row. While claimed the current name
 * reads empty, which every reader already treats as "still working". An archive that could not be written puts the
 * claimed verdict back for the next poll (an insert, so never over a newer verdict) and throws — safe only because
 * nothing was archived, so a stale claim that then wins archives it once. A row that could not be written after the
 * archive is NOT put back, and throws naming the archive. Nothing here closes, presses or releases a workspace.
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
  const claimed = await turnRecords.reviews.deleteVerdict({
    askKey,
    expectedRevision: foreign.revision,
    fileName: CURRENT_VERDICT_FILE,
    home,
  });
  if (claimed.isErr()) {
    // Moved since it was judged: another poller claimed it, or the recorded reviewer rewrote it. Either way not ours.
    if (claimed.error.code === "TURN_RECORD_REVISION_CONFLICT") {
      return undefined;
    }
    throw new Error(claimed.error.message);
  }
  const { archivedPath, written } = await archiveClaimedVerdict({ askKey, atIso, foreign, home, record, turnRecords });
  logger.out({
    line: `archived a late verdict from ${foreign.wroteIt}, a previous round's reviewer, as ${archivedPath}`,
  });
  if (written) {
    logger.out({ line: `recorded in ${join(stateHomePaths({ home }).ledgers, LOOP_BREAKAGE_FILE)}` });
  }
  return archivedPath;
}

/**
 * The claimant's half: insert the claimed verdict under a free archive name, then write its breakage row. A failed
 * archive puts the claimed verdict back for the next poll; a failed row leaves it in the archive. Both throw.
 *
 * @param askKey the ask the verdict belongs to
 * @param atIso the instant the row is stamped with, sampled before the claim
 * @param foreign the claimed verdict: its bytes and the previous round's reviewer who wrote it
 * @param record the review now standing
 * @param turnRecords the review port
 * @returns the archive's store locator, and whether a row was newly written (a duplicate row is not)
 */
async function archiveClaimedVerdict({
  askKey,
  atIso,
  foreign,
  home,
  record,
  turnRecords,
}: {
  askKey: string;
  atIso: string;
  foreign: ForeignVerdict;
  home: string;
  record: ReviewRecord;
  turnRecords: ReviewStores;
}): Promise<{ archivedPath: string; written: boolean }> {
  const archived = await linkVerdictArchive({
    askKey,
    home,
    reviewer: foreign.wroteIt,
    spawnedAt: lateVerdictArchiveInstant({ record }),
    text: foreign.text,
    turnRecords,
  });
  if (archived.isErr()) {
    const back = await putClaimedVerdictBack({ askKey, home, text: foreign.text, turnRecords });
    throw new Error(`the late verdict was not archived (${archived.error.message}); ${back}`);
  }
  const archivedPath = `store:slack-review-verdicts/${askKey}/${archived.value}`;
  const row = writeLateVerdictRow({ archivedPath, atIso, home, record, wroteIt: foreign.wroteIt });
  if (row.failure !== undefined) {
    // NOT put back: the archive already holds the bytes, and a re-inserted row starts again at revision 1, so a
    // poller still holding the judged revision would win its stale claim and archive the same verdict twice.
    throw new Error(
      `the late verdict was archived as ${archivedPath}, but its loop-breakage row was not written ` +
        `(${row.failure.why}) — the archive is the only record of it`,
      { cause: row.failure.cause },
    );
  }
  return { archivedPath, written: row.written };
}

/**
 * Put a claimed late verdict back under the current name for the next poll, as an INSERT so it never lands over a
 * verdict the recorded reviewer wrote after the claim. When that name is taken, the bytes are kept under a fresh
 * `verdict-claim-` name instead — no reader takes one for a current or a superseded verdict, exactly as the claim file
 * main left standing when its own restore found the path taken — so a lost race never loses the verdict.
 *
 * @param askKey the ask the verdict belongs to
 * @param text the claimed verdict's exact bytes
 * @param turnRecords the review port
 * @returns one clause saying where the bytes went, for the caller's refusal
 */
async function putClaimedVerdictBack({
  askKey,
  home,
  text,
  turnRecords,
}: {
  askKey: string;
  home: string;
  text: string;
  turnRecords: ReviewStores;
}): Promise<string> {
  const back = await turnRecords.reviews.insertVerdict({ askKey, fileName: CURRENT_VERDICT_FILE, home, text });
  if (back.isOk()) {
    return "the claimed verdict was put back for the next poll";
  }
  if (back.error.code !== "TURN_RECORD_ALREADY_EXISTS") {
    return `the claimed verdict could not be put back (${back.error.message})`;
  }
  const kept = `verdict-claim-${randomUUID()}.json`;
  const aside = await turnRecords.reviews.insertVerdict({ askKey, fileName: kept, home, text });
  if (aside.isOk()) {
    return `a newer verdict took the current name, so the claimed one is kept as store:slack-review-verdicts/${askKey}/${kept}`;
  }
  return `a newer verdict took the current name and the claimed one could not be kept aside (${aside.error.message})`;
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
