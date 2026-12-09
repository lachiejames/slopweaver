/*
 * Whether `turn review --answer` may open a round at all, judged on the OUTGOING round before anything is
 * archived, recorded or booted — and the per-ask lock that keeps two opens from judging the same absence.
 *
 * ## The defect this closes
 *
 * A re-run of `turn review --dispatch <id> --answer <file>` used to boot a reviewer with no look at whether one
 * was already working: the outgoing record was read only for the round it carried, through a reader that folds
 * an unreadable or truncated `record.json` into "no review". So a record that would not parse re-opened round 1
 * beside a live reviewer, and a readable one booted the next round's reviewer while the outgoing one was still
 * mid-verdict. A Codex review of the harness stage that moved this code built the counterexample: a live reviewer,
 * its session-ledger row open, its record truncated, and a second `turn review` with the same answer.
 *
 * ## The rule, and why it is judged on the stored records
 *
 * - No record (a genuine absence) opens round 1.
 * - A record that is there but will not read — or a store that cannot be reached — REFUSES: it cannot prove no
 *   reviewer is live.
 * - A readable record whose round is still IN FLIGHT (`reviewRoundInFlight`: never released, and its recorded
 *   reviewer has not written its OWN verdict) REFUSES, naming `--poll --wait` and `--close`.
 * - Otherwise the next round opens. A round whose reviewer wrote its own verdict — CHANGES included — is done,
 *   so fix-and-re-review needs no `--close` first, exactly as before.
 *
 * Stored records, not a live harness probe: that is the in-flight predicate the lease posture, the sweep and the watch
 * line already read, it fails closed, and the remedy verb `--close` is where live truth is already read — it
 * releases a reviewer whose session is gone and refuses one that is still working. A refusal therefore never
 * strands an ask: a dead reviewer is one `--close` away, and a live one is one `--poll --wait` away.
 *
 * ## The lock
 *
 * The file rule holds across SEQUENTIAL re-runs. Two opens at the same instant could both read ABSENT before
 * either writes a record, because the thread preflight, the image read and the harness boot all sit between the
 * read and the write. So the whole judge-then-boot window runs under one operation lock per ask.
 *
 * The lease never ages out while its holder lives. That window awaits the thread read, the image read and the
 * harness boot, with no bound on any of them, and the lock's default 15-minute threshold takes a LIVE holder over
 * without fencing it — a Codex review built exactly that: an open still awaiting its preflight at minute 15, and a
 * second open admitted beside it on the same absent record. A holder whose process has died is still taken over.
 *
 * ## What the ANSWER refuses, once the outgoing round allows a new one
 *
 * {@link openRefusals} is the other half of admission: the answer's own preflight, the round-1 thread check and
 * the round-after-CLEAN refusal. It reads the round the outgoing one hands down, so it runs only after the
 * outgoing round has been judged.
 */

import { logger } from "#lib/logger.js";
import { err, ok, type Result } from "#lib/result.js";
import { acquireOperationLock, type OperationLockHandle } from "../../../admit/operationLock.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { preflightRefusal } from "../../../live/turn/answerPreflight.js";
import type { VerdictFileRead } from "../../../live/turn/reviewPoll.js";
import { reviewRoundInFlight } from "../../../live/turn/reviewRoundInFlight.js";
import type { CarriedForward } from "../../../live/turn/reviewRounds.js";
import {
  type ReviewRecordState,
  type ReviewStores,
  readReviewRecordState,
  readVerdictFile,
} from "../../../live/turn/reviewStore.js";
import type { AnswerFormAnswer } from "../../../outbound/assistant/answerForm.js";
import { identityRosterPort } from "../../../silver/identityRoster.js";
import { type TurnCommandError, TurnCommandErrors } from "./errors.js";
import { reviewAfterCleanRefusal } from "./reviewAfterClean.js";
import type { ReviewSubject } from "./reviewSubject.js";
import { roundOneThreadRefusals } from "./reviewThreadPreflight.js";

/**
 * The outgoing round as one snapshot: its record's state and, only when that record read, its verdict file. The
 * refusal and the inherited round are both judged on this one read, so they cannot disagree about it.
 */
export type OutgoingRound =
  | Exclude<ReviewRecordState, { readonly kind: "present" }>
  | (Extract<ReviewRecordState, { readonly kind: "present" }> & { readonly verdictRead: VerdictFileRead });

/**
 * Read the outgoing round once: the record, then its verdict file when there is a record to name one.
 *
 * @param askIdentity the ask a review is being opened on
 * @param home the resolved state home
 * @param turnRecords the review port; an outage reads as an `unreadable` record, which refuses the open
 * @returns the snapshot {@link outgoingRoundRefusal} and `inheritedRound` both read
 */
export async function readOutgoingRound({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<OutgoingRound> {
  const state = await readReviewRecordState({ askIdentity, home, turnRecords });
  if (state.kind !== "present") {
    return state;
  }
  return { ...state, verdictRead: await readVerdictFile({ home, record: state.record, turnRecords }) };
}

/**
 * Why the outgoing round forbids opening another, or `undefined` when it does not. Pure.
 *
 * @param askIdentity the ask, for the poll and close commands a refusal names
 * @param outgoing the outgoing round, as {@link readOutgoingRound} read it
 * @returns the refusal, or `undefined` when a round may open
 */
export function outgoingRoundRefusal({
  askIdentity,
  outgoing,
}: {
  askIdentity: AskIdentity;
  outgoing: OutgoingRound;
}): TurnCommandError | undefined {
  if (outgoing.kind === "absent") {
    return undefined;
  }
  if (outgoing.kind === "unreadable") {
    return TurnCommandErrors.reviewRecordUnreadable({ path: outgoing.path, reason: outgoing.reason });
  }
  const { record, verdictRead } = outgoing;
  if (verdictRead.kind === "present" || !reviewRoundInFlight({ record, verdictRead })) {
    return undefined;
  }
  return TurnCommandErrors.reviewerStillOpen({
    askIdentity,
    round: record.round,
    session: record.reviewer,
    verdictKind: verdictRead.kind,
  });
}

/** The operation-lock key for opening a review on one ask, one per ask. Pure. */
function reviewOpenLockKey({ askIdentity }: { askIdentity: AskIdentity }): string {
  return `turn-review-open:${askIdentity.channel}:${askIdentity.messageTs}`;
}

/**
 * Take the per-ask open lock, or say another open holds it. The lease never goes stale while its holder lives, so
 * a slow open is never joined by a second; a holder whose process died is taken over by the lock itself, so a
 * crashed open never wedges the ask.
 *
 * @param askIdentity the ask a review is being opened on
 * @param home the state home the lock lives under
 * @param nowIso the instant of the attempt
 * @returns the held lock to release once the open has finished, or the refusal
 */
export function claimReviewOpen({
  askIdentity,
  home,
  nowIso,
}: {
  askIdentity: AskIdentity;
  home: string;
  nowIso: string;
}): Result<OperationLockHandle, TurnCommandError> {
  const held = acquireOperationLock({
    home,
    key: reviewOpenLockKey({ askIdentity }),
    nowIso,
    staleAfterMs: Number.POSITIVE_INFINITY,
  });
  return held.isErr() ? err(TurnCommandErrors.reviewOpenLocked({ cause: held.error })) : ok(held.value);
}

/** What the caller said about its own read of the thread: `--read-through` and `--delta-cleared`. */
export interface ThreadReadClaim {
  readonly cleared: boolean;
  readonly readThrough: string | undefined;
}

/**
 * The round-1 live thread check, or nothing on a later round — whose reviewer re-reads the tail itself and whose
 * send re-reads it again (`./reviewThreadPreflight.ts`'s header). Named on stderr when the flags were passed to
 * a later round, so they are never silently a no-op.
 *
 * @param home the resolved state home
 * @param round which round this would be
 * @param subject the ask whose thread is read
 * @param threadRead what the caller claimed about its read
 * @returns the refusal lines, empty when the round may open
 */
async function threadRefusals({
  home,
  round,
  subject,
  threadRead,
}: {
  home: string;
  round: number;
  subject: ReviewSubject;
  threadRead: ThreadReadClaim;
}): Promise<readonly string[]> {
  if (round > 1) {
    if (threadRead.cleared || threadRead.readThrough !== undefined) {
      logger.error({
        msg: `turn review: --read-through/--delta-cleared are checked before round 1 only; this is round ${String(round)}, whose reviewer re-reads the thread itself`,
      });
    }
    return [];
  }
  return roundOneThreadRefusals({
    askIdentity: subject.askIdentity,
    cleared: threadRead.cleared,
    home,
    nowIso: new Date().toISOString(),
    readThrough: threadRead.readThrough,
  });
}

/**
 * Every reason the ANSWER forbids this round, before anything is booted: its own preflight, then — on round 1 —
 * a thread that moved past the draft's read (`./reviewThreadPreflight.ts`), then a round that would follow a
 * CLEAN one (`./reviewAfterClean.ts`).
 *
 * @param answer the validated answer this round would review
 * @param home the resolved state home
 * @param inherited what the outgoing round left, from `inheritedRound`
 * @param subject the ask, its brief and the decision
 * @param threadRead what the caller claimed about its own read of the thread
 * @param turnRecords the review port the clean round's verdict and reviewed answer are read through
 * @returns the refusal lines, empty when the round may open
 */
export async function openRefusals({
  answer,
  home,
  inherited,
  subject,
  threadRead,
  turnRecords,
}: {
  answer: AnswerFormAnswer;
  home: string;
  inherited: CarriedForward;
  subject: ReviewSubject;
  threadRead: ThreadReadClaim;
  turnRecords: ReviewStores;
}): Promise<readonly string[]> {
  // The composition root for the roster port: this verb is a CLI shell, so the store row is read here.
  const blocked = await preflightRefusal({ answer, brief: subject.brief, home, identityRoster: identityRosterPort() });
  if (blocked.length > 0) {
    return blocked;
  }
  const moved = await threadRefusals({ home, round: inherited.round, subject, threadRead });
  if (moved.length > 0) {
    return moved;
  }
  return reviewAfterCleanRefusal({
    answer,
    askIdentity: subject.askIdentity,
    env: process.env,
    home,
    inherited,
    turnRecords,
  });
}
