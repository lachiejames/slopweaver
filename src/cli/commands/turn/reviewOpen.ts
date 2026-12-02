/*
 * The OPEN mode: validate the answer, open a reviewer onto it on the worker's own recorded harness, record where
 * that reviewer is, deliver its pickup, and report.
 *
 * The prepare-then-record-then-deliver order is the contract, and the launcher keeps it on either harness: the
 * record is written inside its initial-message resolver, at the address the harness prepared, so a reviewer that
 * reads its packet before the record naming it exists is the race this ordering closes — the same one `turn
 * dispatch` closes for a worker. `./reviewPacket.js` owns what the reviewer READS; this file owns when it is
 * opened.
 */
import { readFileSync } from "node:fs";

import { opusSpawnEffort } from "../../../cmux/modelPin.js";
import { planReviewSession } from "../../../cmux/plan.js";
import { runningCheckoutBranch, runningCheckoutRoot } from "../../../lib/gitRepo.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { answerableProjectionOf, validateAnswerForDispatch } from "../../../live/turn/briefAnswerable.js";
import { answerDigestOf } from "../../../live/turn/poster.js";
import { appendProgressLogEvent } from "../../../live/turn/progressLog.js";
import { reviewerPickupPrompt } from "../../../live/turn/review.js";
import { resolveReviewPacketImages } from "../../../live/turn/reviewImages.js";
import { archiveSupersededVerdict, reviewPaths, writeReviewedAnswer } from "../../../live/turn/reviewStore.js";
import { packetCarriesClock } from "../../../live/turn/reviewThroughput.js";
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import { type AnswerFormAnswer, parseAnswerArm } from "../../../outbound/assistant/answerForm.js";
import { botAnswerBareRefContext } from "../../bareRefContext.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { type TurnCommandError, TurnCommandErrors, turnCommandErrorLines } from "./errors.js";
import { refuse } from "./reviewCommon.js";
import { recordCarryStarvation, recordRoundCap } from "./reviewLedger.js";
import {
  claimReviewOpen,
  openRefusals,
  outgoingRoundRefusal,
  readOutgoingRound,
  type ThreadReadClaim,
} from "./reviewOpenAdmission.js";
import { inheritedRound, recordReview } from "./reviewPacket.js";
import { type ReviewSubject, readJson } from "./reviewSubject.js";
import { launchTurnSession } from "./turnSessionHost.js";

/*
 * An early return rather than `runningCheckoutBranch() ?? "detached"`: `no-silent-fallback` refuses the `??`,
 * and oxlint's `prefer-nullish-coalescing` refuses the ternary and the let-reassign spelling of the same
 * idea, so a returning statement is the shape that satisfies both (`resolveHome`, `src/cli/optionParsers.ts`).
 * A detached HEAD is a real checkout state the reviewer's plan has to name, not an error.
 */
function reviewBranchLabel(): string {
  const branch = runningCheckoutBranch();
  if (branch === undefined) {
    return "detached";
  }
  return branch;
}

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
 * The reviewer's packet and record, written at the address its harness prepared — then the packet's clock checked,
 * before a single character of the pickup is sent.
 *
 * Every failure is an `err`, never a throw: this runs inside the launcher's initial-message resolver, and an `err`
 * there is what makes the launcher send nothing (and, on the app, abort the prepared session).
 *
 * @param record writes the packet and the record for the reviewer at its prepared address
 * @param reviewer where the harness prepared the reviewer
 * @returns `ok` once both are on disk and the packet carries its clock, or why the pickup must not be sent
 */
function recordBeforePickup({
  record,
  reviewer,
}: {
  record: (options: { reviewer: FreshVisibleSessionRef }) => string;
  reviewer: FreshVisibleSessionRef;
}): Result<void, TurnCommandError> {
  let packetPath: string;
  try {
    packetPath = record({ reviewer });
  } catch (error) {
    return err(TurnCommandErrors.reviewerBootFailed({ cause: `its record could not be written: ${String(error)}` }));
  }
  // The packet's clock is composed by code, so this only fires if a later edit drops it — and then no
  // reviewer starts a round blind to the fact that it is on the asker's critical path.
  if (!packetCarriesClock({ packet: readFileSync(packetPath, "utf8") })) {
    return err(TurnCommandErrors.packetWithoutClock({ packetPath, session: reviewer }));
  }
  return ok(undefined);
}

/**
 * Open the reviewer on the subject's harness — the worker's own recorded one, or the default for a direct review —
 * write its packet and record at the address the harness prepared, then deliver its pickup: one launch, in that
 * order, through the same recording launcher the worker opened through, which files its ledger row.
 *
 * An `unwitnessed` delivery is accepted rather than refused, and says so on stderr. The line was accepted by the
 * harness, so the reviewer most likely has it queued; refusing here would close and re-open a session that is
 * about to start work, and the `turn review --poll` this verb prints next is the check that actually settles
 * whether a verdict is coming. See `../../../cmux/pickupWitnessWindow.ts`'s `sendPickupOnceThenWitness` for why
 * the line is typed once on cmux.
 *
 * @param home the resolved state home
 * @param plan the reviewer's plan, naming the pickup text
 * @param record writes the packet and the record at the prepared address, answering the packet's path
 * @param subject the ask, naming the harness the reviewer opens on
 * @returns the reviewer's locator once its pickup was sent, or the reason it was not
 */
async function launchReviewer({
  home,
  plan,
  record,
  subject,
}: {
  home: string;
  plan: ReturnType<typeof planReviewSession>;
  record: (options: { reviewer: FreshVisibleSessionRef }) => string;
  subject: ReviewSubject;
}): Promise<Result<FreshVisibleSessionRef, TurnCommandError>> {
  const refusal: { error: TurnCommandError | undefined } = { error: undefined };
  const launch = await launchTurnSession({
    beforeDelivery: ({ session }) => {
      const written = recordBeforePickup({ record, reviewer: session });
      if (written.isErr()) {
        refusal.error = written.error;
        return err(written.error.message);
      }
      return ok(undefined);
    },
    harness: subject.harness,
    home,
    launchVerb: "turn review",
    plan,
  });
  if (launch.isErr()) {
    if (refusal.error !== undefined) {
      return err(refusal.error);
    }
    const { failure, prepared, recorded } = launch.error;
    // `prepared!` is honest: the record is only written once the harness handed over the prepared address.
    return recorded
      ? err(
          TurnCommandErrors.reviewerPickupUnsent({
            askIdentity: subject.askIdentity,
            cause: failure.message,
            session: prepared!,
          }),
        )
      : err(TurnCommandErrors.reviewerBootFailed({ cause: failure.message }));
  }
  const { delivery, session } = launch.value;
  if (delivery.kind === "unwitnessed") {
    logger.error({
      msg:
        `turn review: the reviewer's pickup line was sent into ${session.handle}, its composer was ` +
        `submitted again, and nothing witnessed it arriving — it was NOT re-typed, because a queued prompt ` +
        `looks exactly like this. Poll for the verdict as normal; do not type the line in by hand.`,
    });
  }
  return ok(session);
}

/** The reviewer's plan for one subject — the current checkout, the pinned model, the pickup naming the packet. */
function reviewPlan({
  model,
  paths,
  subject,
}: {
  model: string;
  paths: ReturnType<typeof reviewPaths>;
  subject: ReviewSubject;
}): ReturnType<typeof planReviewSession> {
  const effort = opusSpawnEffort({ host: subject.host, model });
  return planReviewSession({
    askChannel: subject.askIdentity.channel,
    askMessageTs: subject.askIdentity.messageTs,
    askQuestion: subject.brief.question,
    branch: reviewBranchLabel(),
    ...(effort === undefined ? {} : { effort }),
    host: subject.host,
    model,
    pickupCommand: reviewerPickupPrompt({ packetPath: paths.packet, verdictPath: paths.verdict }),
    repoRoot: runningCheckoutRoot(),
    spawnedAt: new Date().toISOString(),
  });
}

/**
 * Move the outgoing round's verdict out of the fixed path, and say so when there was one.
 *
 * @param paths the ask's review paths
 */
function archiveAndReport({ paths }: { paths: ReturnType<typeof reviewPaths> }): void {
  const archived = archiveSupersededVerdict({ paths });
  if (archived !== undefined) {
    logger.out({ line: `archived the previous round's verdict to ${archived} before opening this one` });
  }
}

/**
 * What an opened review prints — where the reviewer is, which bytes it is bound to, where its verdict lands.
 *
 * @param answerDigest the digest the verdict must name for the door to accept it
 * @param model the reviewer's pinned model
 * @param paths the ask's review paths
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
  paths: ReturnType<typeof reviewPaths>;
  round: number;
  handle: string;
}): void {
  logger.out({
    line: `reviewer opened in ${handle} (model ${model}, round ${String(round)}) — packet ${paths.packet}`,
  });
  logger.out({ line: `digest ${answerDigest}` });
  logger.out({ line: `verdict will land at ${paths.verdict}` });
}

/**
 * File this round on the turn's progress log, so the card's loop draws it as a phase. Called only once a
 * reviewer holds its pickup: a round that never opened would be a phase nothing happened in. The card shows
 * it on the next push, by whichever writer.
 *
 * @param askIdentity the ask whose progress log this appends to
 * @param home the resolved state home
 * @param round the review round that just opened
 */
function recordReviewPhase({
  askIdentity,
  home,
  round,
}: {
  askIdentity: ReviewSubject["askIdentity"];
  home: string;
  round: number;
}): void {
  appendProgressLogEvent({ askIdentity, event: { kind: "review", round, tsIso: new Date().toISOString() }, home });
}

/** What {@link openReview} is handed once the subject and the answer are resolved. */
interface OpenReviewInput {
  readonly answer: AnswerFormAnswer;
  readonly answerPath: string;
  readonly home: string;
  readonly model: string;
  readonly subject: ReviewSubject;
  readonly threadRead: ThreadReadClaim;
}

/**
 * The open mode, once the subject and answer are resolved: judge the outgoing round, then boot, record, deliver,
 * report — all under the ask's open lock, so two opens at once cannot both judge the same absence
 * (`./reviewOpenAdmission.ts`).
 *
 * @param input the validated answer, where it was read from, the home, the reviewer's model, the subject and the
 *   caller's claim about its own read of the thread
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
 * {@link openReview}'s body, with the open lock held.
 *
 * The outgoing round is read ONCE and judged before anything else: an unreadable record, or a round whose reviewer
 * is still in flight, refuses before the archive, the loop-breakage rows, the reviewed answer, the session-ledger
 * row or a boot. The round this one inherits comes off the same read.
 *
 * The packet's images are resolved BEFORE the launch, not inside the synchronous `recordReview` the launcher's
 * resolver runs, so the packet's one filesystem read stays visible to every caller. An attachment that will not
 * read is a ROW in the inventory, never a dropped entry — a packet silently omitting a picture it could not open
 * tells the reviewer there is nothing to look at.
 *
 * @param input everything {@link openReview} was handed
 * @returns the exit code: OK once a reviewer is booted and holding its pickup
 */
async function openReviewHeld({
  answer,
  answerPath,
  home,
  model,
  subject,
  threadRead,
}: OpenReviewInput): Promise<number> {
  const paths = reviewPaths({ askIdentity: subject.askIdentity, home });
  // Read the outgoing round BEFORE the archive moves its verdict out of the way — whether a reviewer is still on
  // it, the round number and the claims it left open all come off files this verb's next steps disturb.
  const outgoing = readOutgoingRound({ askIdentity: subject.askIdentity, home });
  const occupied = outgoingRoundRefusal({ askIdentity: subject.askIdentity, outgoing });
  if (occupied !== undefined) {
    return refuse({ code: EXIT_ERROR, errors: turnCommandErrorLines({ error: occupied }) });
  }
  const inherited = inheritedRound({ outgoing });
  const blocked = await openRefusals({ answer, home, inherited, subject, threadRead });
  if (blocked.length > 0) {
    return refuse({ code: EXIT_ERROR, errors: blocked });
  }
  // BEFORE the spawn, not only when the record is written. A verdict left at the fixed path by a previous
  // round is what made `--poll` close the incoming reviewer, so no reviewer is opened while one is still
  // sitting there — and a session must not have to remember this, which is why it is here and not in a skill.
  archiveAndReport({ paths });
  recordRoundCap({ askIdentity: subject.askIdentity, home, round: inherited.round });
  recordCarryStarvation({ askIdentity: subject.askIdentity, home, inherited });
  const plan = reviewPlan({ model, paths, subject });
  const answerDigest = answerDigestOf({ answer });
  const images = await resolveReviewPacketImages({ paths: answer.images });
  const launched = await launchReviewer({
    home,
    plan,
    record: ({ reviewer }) => {
      writeReviewedAnswer({ answer, askIdentity: subject.askIdentity, digest: answerDigest, home });
      recordReview({
        answer,
        answerDigest,
        answerPath,
        home,
        images,
        inherited,
        reviewer,
        spawnedAt: plan.spawnedAt,
        subject,
      });
      return paths.packet;
    },
    subject,
  });
  if (launched.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: turnCommandErrorLines({ error: launched.error }) });
  }
  recordReviewPhase({ askIdentity: subject.askIdentity, home, round: inherited.round });
  reportOpened({ answerDigest, handle: launched.value.handle, model, paths, round: inherited.round });
  return EXIT_OK;
}
