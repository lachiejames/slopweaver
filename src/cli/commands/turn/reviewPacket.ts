/*
 * Composing one round's reviewer packet, and writing the record that round is known by.
 *
 * Split from the open mode because the two answer different questions: this file decides WHAT the reviewer
 * reads and what the round inherits, while `./reviewOpen.js` decides when a reviewer is booted and in what
 * order the boot, the record and the pickup happen. Neither reading mode imports this file.
 */
import type { AnswerChange } from "../../../live/turn/answerChange.js";
import type { JudgementProfile } from "../../../live/turn/judgementProfile.js";
import {
  REVIEW_RECORD_SCHEMA_VERSION,
  type ReviewRecord,
  reviewerPacket,
  reviewPartyName,
} from "../../../live/turn/review.js";
import type { ReviewPacketImage } from "../../../live/turn/reviewImages.js";
import { type CarriedForward, carriedForwardOf } from "../../../live/turn/reviewRounds.js";
import type { ReviewPaths } from "../../../live/turn/reviewStore.js";
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import type { AnswerFormAnswer } from "../../../outbound/assistant/answerForm.js";
import type { OutgoingRound } from "./reviewOpenAdmission.js";
import type { ReviewSubject } from "./reviewSubject.js";

/*
 * Written as an early return rather than `profile?.voice.principles ?? []` because `no-silent-fallback`
 * refuses the `??`, and oxlint's `prefer-nullish-coalescing` refuses both the ternary and the let-reassign
 * spelling of the same idea — a returning statement is what satisfies both gates (`resolveHome`,
 * `src/cli/optionParsers.ts`, carries the measurement). An absent profile is a turn with no mined voice,
 * which is a real state and not an error, so the empty list is named here rather than inline at the call.
 */
function voicePrinciplesOf({ profile }: { profile: JudgementProfile | undefined }): readonly string[] {
  if (profile === undefined) {
    return [];
  }
  return profile.voice.principles;
}

/**
 * What the incoming round inherits from the one it replaces, read BEFORE anything is archived or overwritten.
 *
 * The outgoing record is where the round number comes from, and the verdict still sitting at the fixed path is
 * where the unresolved claims come from — but only when it is that reviewer's OWN verdict, which is exactly
 * what `readVerdictFile` classifies. A `superseded` file belongs to a round further back and is not evidence
 * about the round now ending.
 *
 * It reads nothing itself: it takes the one snapshot `./reviewOpenAdmission.ts` already judged, so the round it
 * inherits is the round that was admitted. Only a READABLE outgoing record is ever passed here — an unreadable
 * one refused before this — so absence is the one way to be round 1.
 *
 * @param outgoing the outgoing round, as `readOutgoingRound` read it
 * @returns the round number and claims the incoming round carries forward
 */
export function inheritedRound({ outgoing }: { outgoing: OutgoingRound }): CarriedForward {
  if (outgoing.kind !== "present") {
    return carriedForwardOf({ outgoing: undefined, previousVerdict: undefined });
  }
  const read = outgoing.verdictRead;
  return carriedForwardOf({
    outgoing: outgoing.record,
    previousVerdict: read.kind === "present" ? read.verdict : undefined,
  });
}

/**
 * Compose the packet this round's reviewer reads.
 *
 * Its own function so {@link recordReview} stays the record it writes: composing is seventeen inputs and
 * writing is two, and holding both in one body is what pushed it past the length a reader keeps.
 *
 * @param answer the composed answer being reviewed
 * @param answerDigest the digest the verdict must bind to
 * @param changes what moved since the previous round's reviewed answer, read before the spawn
 * @param images the resolved attachment inventory
 * @param inherited what the previous round settled and left open
 * @param reviewerSession how this reviewer is named in the record
 * @param spawnedAt when this round's reviewer was booted, for the packet's clock
 * @param subject the ask, its brief and the decision that dispatched it
 * @param verdictPath where the reviewer must write
 * @returns the packet text
 */
function packetFor({
  answer,
  answerDigest,
  changes,
  images,
  inherited,
  reviewerSession,
  spawnedAt,
  subject,
  verdictPath,
}: {
  answer: AnswerFormAnswer;
  answerDigest: string;
  changes: readonly AnswerChange[] | undefined;
  images: readonly ReviewPacketImage[];
  inherited: CarriedForward;
  reviewerSession: string;
  spawnedAt: string;
  subject: ReviewSubject;
  verdictPath: string;
}): string {
  const { ownerDirectives = [], profile } = subject.brief.routingInput;
  return reviewerPacket({
    answer,
    answerDigest,
    askIdentity: subject.askIdentity,
    askPermalink: subject.askPermalink,
    authorSession: subject.authorSession,
    briefPath: subject.briefPath,
    carriedReads: inherited.carriedReads,
    carriedSettled: inherited.carriedSettled,
    carriedUnresolved: inherited.carriedUnresolved,
    changes,
    clock: { reviewStartedAt: inherited.reviewStartedAt, spawnedAt },
    decision: subject.decision,
    images,
    ownerDirectiveCount: ownerDirectives.length,
    question: subject.brief.question,
    reviewerSession,
    round: inherited.round,
    verdictPath,
    voicePrinciples: voicePrinciplesOf({ profile }),
  });
}

/** One booted reviewer's packet and record, composed at the address its harness prepared. */
export interface ComposedReview {
  readonly packet: string;
  readonly record: ReviewRecord;
}

/**
 * Compose the packet and the record for a booted reviewer. Pure: the caller writes the packet into the drop BEFORE
 * the pickup line, so a fast reviewer never reads a path that is not there yet, and stores both once the reviewer
 * holds its pickup (`../../../live/turn/reviewStore.ts`'s `storeReview`).
 *
 * @param answer the composed answer being reviewed
 * @param answerDigest the digest the verdict must bind to
 * @param answerPath where the worker's answer file is
 * @param changes what moved since the previous round's reviewed answer
 * @param images the resolved attachment inventory
 * @param inherited what the previous round settled and left open
 * @param paths the ask's drop paths — the packet the reviewer reads and the verdict it writes
 * @param reviewer where the harness prepared the reviewer
 * @param spawnedAt when this round's reviewer was booted
 * @param subject the ask, its brief and the decision that dispatched it
 * @returns the packet text and the record
 */
export function composeReview({
  answer,
  answerDigest,
  answerPath,
  changes,
  images,
  inherited,
  paths,
  reviewer,
  spawnedAt,
  subject,
}: {
  answer: AnswerFormAnswer;
  answerDigest: string;
  answerPath: string;
  changes: readonly AnswerChange[] | undefined;
  images: readonly ReviewPacketImage[];
  inherited: CarriedForward;
  paths: ReviewPaths;
  reviewer: FreshVisibleSessionRef;
  spawnedAt: string;
  subject: ReviewSubject;
}): ComposedReview {
  const reviewerSession = reviewPartyName({ role: "reviewer", session: reviewer });
  const record: ReviewRecord = {
    ...subject.askIdentity,
    answerDigest,
    answerPath,
    authorSession: subject.authorSession,
    carriedUnresolved: inherited.carriedUnresolved,
    packetPath: paths.packet,
    reviewer,
    reviewerSession,
    reviewStartedAt: inherited.round === 1 ? spawnedAt : inherited.reviewStartedAt,
    round: inherited.round,
    schemaVersion: REVIEW_RECORD_SCHEMA_VERSION,
    spawnedAt,
    verdictPath: paths.verdict,
  };
  return {
    packet: packetFor({
      answer,
      answerDigest,
      changes,
      images,
      inherited,
      reviewerSession,
      spawnedAt,
      subject,
      verdictPath: paths.verdict,
    }),
    record,
  };
}
