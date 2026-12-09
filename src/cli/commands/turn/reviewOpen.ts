/*
 * The OPEN mode: validate the answer, open a reviewer onto it on the worker's own recorded harness, record where
 * that reviewer is, deliver its pickup, and report.
 *
 * The prepare-then-record-then-deliver order is the contract, and the launcher keeps it on either harness: the
 * record is stored — and the packet materialised into the ask's drop — inside its pre-delivery step, at the address
 * the harness prepared, so a reviewer that reads its packet before the record naming it exists is the race this
 * ordering closes — the same one `turn dispatch` closes for a worker. `./reviewPacket.js` owns what the reviewer
 * READS; this file owns when it is opened, and `./reviewLaunch.ts` the launch that opens it.
 */
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { answerableProjectionOf, validateAnswerForDispatch } from "../../../live/turn/briefAnswerable.js";
import type { TurnRecordPorts } from "../../../live/turn/ports.js";
import { answerDigestOf } from "../../../live/turn/poster.js";
import { appendProgressLogEvent } from "../../../live/turn/progressLog.js";
import { type ReviewPaths, reviewPaths } from "../../../live/turn/reviewDrop.js";
import { resolveReviewPacketImages } from "../../../live/turn/reviewImages.js";
import {
  archiveSupersededVerdict,
  previousAnswerChanges,
  writeReview,
  writeReviewedAnswer,
} from "../../../live/turn/reviewStore.js";
import { type AnswerFormAnswer, parseAnswerArm } from "../../../outbound/assistant/answerForm.js";
import { botAnswerBareRefContext } from "../../bareRefContext.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { type TurnCommandError, TurnCommandErrors, turnCommandErrorLines } from "./errors.js";
import { refuse } from "./reviewCommon.js";
import { launchReviewer, type RecordReviewer, reviewPlan } from "./reviewLaunch.js";
import { recordCarryStarvation, recordRoundCap } from "./reviewLedger.js";
import {
  claimReviewOpen,
  openRefusals,
  outgoingRoundRefusal,
  readOutgoingRound,
  type ThreadReadClaim,
} from "./reviewOpenAdmission.js";
import { type ComposedReview, composeReview, inheritedRound } from "./reviewPacket.js";
import { type ReviewSubject, readJson } from "./reviewSubject.js";

/**
 * The answer, parsed through the door's own schema and checked against the decision it was judged under.
 *
 * @param answerPath the composed answer on disk
 * @param subject the ask, its brief and the decision that dispatched it
 * @param home the resolved state home
 * @returns the parsed answer, or every reason it would be refused before a reviewer ever saw it
 */
export function validatedAnswer({
  answerPath,
  subject,
  home,
}: {
  answerPath: string;
  subject: ReviewSubject;
  home: string;
}): Result<AnswerFormAnswer, TurnCommandError> {
  const raw = readJson({ path: answerPath, what: "answer" });
  if (raw.isErr()) {
    return err(raw.error);
  }
  const answer = parseAnswerArm({ context: botAnswerBareRefContext({ home }), home, raw: raw.value });
  if (answer.isErr()) {
    return err(TurnCommandErrors.upstreamRefused({ reasons: answer.error }));
  }
  const validated = validateAnswerForDispatch({
    answer: answer.value,
    brief: answerableProjectionOf({ brief: subject.brief }),
    decision: subject.decision,
  });
  return validated.isErr()
    ? err(TurnCommandErrors.answerPreflightRefused({ cause: validated.error.message }))
    : ok(answer.value);
}

/**
 * What an opened review prints — where the reviewer is, which bytes it is bound to, where its verdict lands.
 *
 * @param answerDigest the digest the verdict must name for the door to accept it
 * @param model the reviewer's pinned model
 * @param paths the ask's drop paths
 * @param round which round this is, 1-based
 * @param handle the reviewer's own handle on its harness
 */
function reportOpened({
  answerDigest,
  model,
  paths,
  round,
  handle,
}: {
  answerDigest: string;
  model: string;
  paths: ReviewPaths;
  round: number;
  handle: string;
}): void {
  logger.out({
    line: `reviewer opened in ${handle} (model ${model}, round ${String(round)}) — packet ${paths.packet}`,
  });
  logger.out({ line: `digest ${answerDigest}` });
  logger.out({ line: `verdict will land at ${paths.verdict}` });
}

/** What {@link openReview} is handed once the subject and the answer are resolved. */
interface OpenReviewInput {
  readonly answer: AnswerFormAnswer;
  readonly answerPath: string;
  readonly home: string;
  readonly model: string;
  readonly subject: ReviewSubject;
  readonly threadRead: ThreadReadClaim;
  readonly turnRecords: TurnRecordPorts;
}

/**
 * The open mode, once the subject and answer are resolved: judge the outgoing round, then boot, record, deliver,
 * report — all under the ask's open lock, so two opens at once cannot both judge the same absence
 * (`./reviewOpenAdmission.ts`).
 *
 * @param input the validated answer, where it was read from, the home, the reviewer's model, the subject, the
 *   caller's claim about its own read of the thread, and the turn records
 * @returns the exit code: OK once a reviewer is booted and holding its pickup
 */
export async function openReview(input: OpenReviewInput): Promise<number> {
  const { askIdentity } = input.subject;
  const claim = claimReviewOpen({ askIdentity, home: input.home, nowIso: new Date().toISOString() });
  if (claim.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: turnCommandErrorLines({ error: claim.error }) });
  }
  try {
    return await openReviewHeld(input);
  } finally {
    claim.value.release();
  }
}

/**
 * Judge the outgoing round, read ONCE, and say what the incoming one may open on. An unreadable record (a store that
 * cannot be reached among them), a round whose reviewer is still in flight, or an answer the admission refuses — each
 * refuses before the archive, the loop-breakage rows, the reviewed answer, the session-ledger row or a boot.
 *
 * @param input everything {@link openReview} was handed
 * @returns the round the incoming one inherits, or the lines to refuse with
 */
async function admittedRound({
  answer,
  home,
  subject,
  threadRead,
  turnRecords,
}: OpenReviewInput): Promise<Result<ReturnType<typeof inheritedRound>>> {
  // Read the outgoing round BEFORE the archive moves its verdict out of the way — whether a reviewer is still on
  // it, the round number and the claims it left open all come off records this verb's next steps disturb.
  const outgoing = await readOutgoingRound({ askIdentity: subject.askIdentity, home, turnRecords });
  const occupied = outgoingRoundRefusal({ askIdentity: subject.askIdentity, outgoing });
  if (occupied !== undefined) {
    return err(turnCommandErrorLines({ error: occupied }));
  }
  const inherited = inheritedRound({ outgoing });
  const blocked = await openRefusals({ answer, home, inherited, subject, threadRead, turnRecords });
  return blocked.length > 0 ? err(blocked) : ok(inherited);
}

/**
 * Store one composed round: the reviewed answer's snapshot, then the packet and the record (`writeReview`, which
 * archives a verdict that landed since the pre-spawn archive — the same guarded step at the other end of the window).
 *
 * @param answer the reviewed answer
 * @param answerDigest its digest
 * @param home the resolved state home
 * @param packetPath the packet's drop path, answered once everything is stored
 * @param review the composed packet and record
 * @param subject the ask
 * @param turnRecords the review port
 * @returns the packet's path, or why the round could not be stored
 */
async function storeComposedReview({
  answer,
  answerDigest,
  home,
  packetPath,
  review,
  subject,
  turnRecords,
}: {
  answer: AnswerFormAnswer;
  answerDigest: string;
  home: string;
  packetPath: string;
  review: ComposedReview;
  subject: ReviewSubject;
  turnRecords: TurnRecordPorts;
}): Promise<Result<string, string>> {
  const snapshot = await writeReviewedAnswer({
    answer,
    askIdentity: subject.askIdentity,
    digest: answerDigest,
    home,
    turnRecords,
  });
  if (snapshot.isErr()) {
    return err(snapshot.error.message);
  }
  const written = await writeReview({ home, packet: review.packet, record: review.record, turnRecords });
  return written.isErr() ? err(written.error.message) : ok(packetPath);
}

/**
 * {@link openReview}'s body, with the open lock held.
 *
 * The packet's images and the change list are read BEFORE the launch, so the pre-delivery step only composes and
 * stores. An attachment that will not read is a ROW in the inventory, never a dropped entry — a packet silently
 * omitting a picture it could not open tells the reviewer there is nothing to look at.
 *
 * @param input everything {@link openReview} was handed
 * @returns the exit code: OK once a reviewer is booted and holding its pickup
 */
async function openReviewHeld(input: OpenReviewInput): Promise<number> {
  const { answer, answerPath, home, model, subject, turnRecords } = input;
  const paths = reviewPaths({ askIdentity: subject.askIdentity, home });
  if (paths.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [paths.error.message] });
  }
  const admitted = await admittedRound(input);
  if (admitted.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: admitted.error });
  }
  const inherited = admitted.value;
  // BEFORE the spawn, not only when the record is written. A verdict a previous round left current is what made
  // `--poll` close the incoming reviewer, so no reviewer is opened while one still stands — and a session must not
  // have to remember this, which is why it is here and not in a skill.
  const archived = await archiveSupersededVerdict({ askIdentity: subject.askIdentity, home, turnRecords });
  if (archived.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [archived.error.message] });
  }
  if (archived.value !== undefined) {
    logger.out({ line: `archived the previous round's verdict as ${archived.value} before opening this one` });
  }
  recordRoundCap({ askIdentity: subject.askIdentity, home, round: inherited.round });
  recordCarryStarvation({ askIdentity: subject.askIdentity, home, inherited });
  const plan = reviewPlan({ model, paths: paths.value, subject });
  const answerDigest = answerDigestOf({ answer });
  const images = await resolveReviewPacketImages({ paths: answer.images });
  const changes = await previousAnswerChanges({
    answer,
    askIdentity: subject.askIdentity,
    home,
    inherited,
    turnRecords,
  });
  const record = reviewRecorder({
    compose: { answer, answerDigest, answerPath, changes, images, inherited, paths: paths.value, subject },
    home,
    spawnedAt: plan.spawnedAt,
    turnRecords,
  });
  const launched = await launchReviewer({ home, plan, record, subject });
  if (launched.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: turnCommandErrorLines({ error: launched.error }) });
  }
  await fileReviewRound({ home, round: inherited.round, subject, turnRecords });
  reportOpened({ answerDigest, handle: launched.value.handle, model, paths: paths.value, round: inherited.round });
  return EXIT_OK;
}

/**
 * The launcher's record step for one round: compose the packet and record for the reviewer the harness prepared,
 * then store them ({@link storeComposedReview}).
 *
 * @param compose everything the packet is composed from but the reviewer and its spawn instant
 * @param home the resolved state home
 * @param spawnedAt the reviewer plan's spawn instant, stamped on the record
 * @param turnRecords the review port
 * @returns the record step the launcher runs before delivery, answering the packet's path
 */
function reviewRecorder({
  compose,
  home,
  spawnedAt,
  turnRecords,
}: {
  compose: Omit<Parameters<typeof composeReview>[0], "reviewer" | "spawnedAt">;
  home: string;
  spawnedAt: string;
  turnRecords: TurnRecordPorts;
}): RecordReviewer {
  return async ({ reviewer }) =>
    storeComposedReview({
      answer: compose.answer,
      answerDigest: compose.answerDigest,
      home,
      packetPath: compose.paths.packet,
      review: composeReview({ ...compose, reviewer, spawnedAt }),
      subject: compose.subject,
      turnRecords,
    });
}

/**
 * File the opened round on the card's progress log — reported, never fatal: the reviewer is already holding its
 * pickup by the time this runs.
 *
 * @param home the resolved state home
 * @param round which round opened, 1-based
 * @param subject the ask
 * @param turnRecords the progress log's port
 */
async function fileReviewRound({
  home,
  round,
  subject,
  turnRecords,
}: {
  home: string;
  round: number;
  subject: ReviewSubject;
  turnRecords: TurnRecordPorts;
}): Promise<void> {
  const phase = await appendProgressLogEvent({
    askIdentity: subject.askIdentity,
    event: { kind: "review", round, tsIso: new Date().toISOString() },
    home,
    turnRecords,
  });
  if (phase.isErr()) {
    logger.error({
      msg: `turn review: this round could not be filed on the card's progress log: ${phase.error.message}`,
    });
  }
}
