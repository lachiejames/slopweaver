/**
 * The independent review of one composed answer — its record and the packet the reviewer reads. Pure:
 * `reviewStore.ts` does the files, `cli/commands/turn/review.ts` does cmux, and `reviewPoll.ts` owns the READ
 * side of the verdict, which nothing here imports.
 *
 * ## The reviewer is briefed by CODE, and that is the whole property
 *
 * The answer-quality gate (`admit/answerQualityGate.ts`) refuses a send whose verdict is missing, stale or
 * self-issued, and the rule behind it is exact: another session's grade counts only when the author did not
 * write that session's instructions. While the LOOP opened every reviewer, the worker that composed the
 * answer never touched the reviewer's prompt. Once the worker owns its ask to the terminal outcome — it
 * posts, so it must be the one that gets the answer reviewed — the same rule has to be kept by a different
 * mechanism, and this module is it: the reviewer's packet is a deterministic function of the answer's own
 * bytes, the decision that dispatched it and the brief it answers. The worker presses the button; it does
 * not write a word the reviewer reads, and the packet says so to the reviewer.
 *
 * What the packet carries is exactly what `skills/loop/reference/reviewer.md` lists — what the question
 * literally asked to be handed, the question, the answer verbatim, its digest, the live-read plan, the
 * evidence the answer claims and its citations, and a pointer to the owner's applicable directives — and
 * nothing else. Not the worker's transcript: that would anchor the reviewer on the author's reasoning, which
 * is the thing a second agent exists to break.
 *
 * The deliverables section leads (`admit/requestedDeliverables.ts`) because ORDER is the fix it carries: a
 * reviewer that reaches "did this hand back what was asked for" after eight sections of claim-checking has
 * already spent the round. Measured: six rounds over two hours, all of them rigorous, on an
 * answer that never carried the link the ask existed for.
 *
 * ## The record is an address, never a claim
 *
 * `ReviewRecord` holds where the reviewer is (its locator on its recorded harness), what it was asked to bind to (the digest)
 * and where it was told to write. It never carries "reviewed" — `--poll` reads the verdict file, fresh, every
 * time, the same discipline `dispatch.ts`'s header explains for the worker's own record.
 *
 * It DOES carry which round this is and what the last round left open, because a round that cannot see either
 * restarts instead of continuing — `reviewRounds.ts` has the measured six-round failure that bought those two
 * fields, and owns every rule about what a late round may escalate.
 */
import { z } from "zod";

import { coreDeliverableReviewLines } from "../../admit/requestedDeliverables.js";
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { AnswerFormAnswer } from "../../outbound/assistant/answerForm.js";
import type { AskIdentity } from "../ask/identity.js";
import type { AnswerChange } from "./answerChange.js";
import { packetEvidenceSections } from "./reviewEvidenceSections.js";
import { reviewImageSectionLines } from "./reviewImageSection.js";
import type { ReviewPacketImage } from "./reviewImages.js";
import type { ReReadClaim, SettledClaim } from "./reviewRounds.js";
import { carriedRoundLines, roundTermsLines } from "./reviewThroughput.js";
import { packetVerdictSection } from "./reviewVerdictSection.js";
import {
  cmuxWorkspaceSessionRefSchema,
  freshSessionRefFromCmuxWorkspace,
  freshVisibleSessionRefSchema,
} from "./sessionRefSchema.js";
import type { FreshVisibleSessionRef, RespondDecision } from "./tier.js";
import { reviewImageClauseLines } from "./userFacingImpactGuidance.js";

/**
 * The review-record schema version. A record at another version is refused, never reinterpreted.
 *
 * 2 since `round`/`carriedUnresolved` joined the record: a version-1 record cannot say which round it is, and
 * a round this program cannot count is a round it cannot narrow. Opening a review REFUSES over a record it
 * cannot parse (`./reviewStore.ts`'s `readReviewRecordState`), rather than reading it as no review and booting
 * a round-1 reviewer beside one that may still be live there.
 *
 * 3 since the reviewer's locator names its harness (`./sessionRefSchema.ts`). A version-2 record is still READ —
 * normalised to the cmux arm, field for field — because a review standing when this build lands must be polled,
 * released and closed exactly as before; nothing writes version 2 any more.
 */
export const REVIEW_RECORD_SCHEMA_VERSION = 3;

/** One opened review, as durably recorded — locator and binding facts only. */
export interface ReviewRecord extends AskIdentity {
  readonly schemaVersion: 3;
  /** The digest the reviewer was told to bind its verdict to — `answerDigestOf` on the exact bytes. */
  readonly answerDigest: string;
  /** The answer file the packet was composed from, so a re-run can tell a re-review from a repeat. */
  readonly answerPath: string;
  /** The packet this program composed for the reviewer. */
  readonly packetPath: string;
  /** Where the reviewer was told to write its verdict — what `--poll` reads. */
  readonly verdictPath: string;
  /** How the packet names the answer's author — what its verdict must carry as `authorSession`. */
  readonly authorSession: string;
  /** How the packet names the reviewer — what its verdict must carry as `reviewerSession`. */
  readonly reviewerSession: string;
  /** The reviewer's locator on its recorded harness — an address to poll and, once the verdict exists, to close. */
  readonly reviewer: FreshVisibleSessionRef;
  readonly spawnedAt: string;
  /** Which round of review this is for the ask, 1-based — see `reviewRounds.ts` for what a late one changes. */
  readonly round: number;
  /** The high-impact claims the PREVIOUS round left unresolved, carried so this round continues rather than restarts. */
  readonly carriedUnresolved: readonly string[];
  /**
   * When round 1 of this ask opened — the packet's clock and the live card read it. Optional so a record
   * written before it existed still parses; absent reads as "not recorded", never as now.
   */
  readonly reviewStartedAt?: string | undefined;
  /**
   * When this reviewer's workspace was released, if it has been. Absent means it is still the ask's live
   * reviewer — which is what stops the ask's terminal path reporting a failed close of a session a
   * well-behaved worker had already closed by hand (`reviewRelease.ts`).
   */
  readonly releasedAt?: string | undefined;
}

/** Every review-record field but the version and the reviewer's locator, shared by both recorded shapes. */
const reviewRecordFields = {
  answerDigest: z.string().min(1),
  answerPath: z.string().min(1),
  authorSession: z.string().min(1),
  carriedUnresolved: z.array(z.string().min(1)).readonly(),
  channel: z.string().min(1),
  messageTs: z.string().min(1),
  packetPath: z.string().min(1),
  releasedAt: z.string().min(1).optional(),
  reviewStartedAt: z.string().min(1).optional(),
  reviewerSession: z.string().min(1),
  round: z.number().int().min(1),
  spawnedAt: z.string().min(1),
  threadTs: z.string().min(1),
  verdictPath: z.string().min(1),
};

/** The strict parse-edge schema for a decoded review record at the current version. */
const reviewRecordSchema = z
  .object({
    ...reviewRecordFields,
    reviewer: freshVisibleSessionRefSchema,
    schemaVersion: z.literal(REVIEW_RECORD_SCHEMA_VERSION),
  })
  .strict() satisfies z.ZodType<ReviewRecord>;

/** A version-2 record, its reviewer a cmux workspace in cmux's own field names, read as the cmux arm. */
const cmuxWorkspaceReviewRecordSchema = z
  .object({
    ...reviewRecordFields,
    reviewer: cmuxWorkspaceSessionRefSchema,
    schemaVersion: z.literal(2),
  })
  .strict()
  .transform((record): ReviewRecord => ({
    ...record,
    reviewer: freshSessionRefFromCmuxWorkspace({ workspace: record.reviewer }),
    schemaVersion: REVIEW_RECORD_SCHEMA_VERSION,
  }));

/**
 * The schema a decoded record is read through, by the version it declares — selected rather than tried as a union,
 * so a malformed record still reports its own field's violation, not a union's bare "invalid input".
 */
function reviewRecordSchemaFor({ value }: { value: unknown }): z.ZodType<ReviewRecord> {
  if (isRecord(value) && value["schemaVersion"] === 2) {
    return cmuxWorkspaceReviewRecordSchema;
  }
  return reviewRecordSchema;
}

/**
 * Parse an already-decoded review record, a version-2 one normalised to the current shape.
 *
 * @param value the decoded JSON value
 * @returns the validated record, or every schema violation
 */
export function parseReviewRecord({ value }: { value: unknown }): Result<ReviewRecord> {
  const parsed = reviewRecordSchemaFor({ value }).safeParse(value);
  return parsed.success ? ok(parsed.data) : err(parsed.error.issues.map((issue) => issue.message));
}

/**
 * How a reviewer session and its author are named to each other — the two strings the verdict must carry,
 * which the door checks differ. A handle alone is not enough: cmux renumbers refs as workspaces close, so the
 * id is what makes the name still point at the same session an hour later. A cmux party reads exactly as it
 * always has (`workspace <ref> (<id>)`); an app party reads `session <handle> (<id>)`.
 *
 * @param role which party this names
 * @param session the party's recorded locator
 * @returns the name the packet and the record both use
 */
export function reviewPartyName({
  role,
  session,
}: {
  role: "author" | "reviewer";
  session: Pick<FreshVisibleSessionRef, "handle" | "harness" | "sessionId">;
}): string {
  const noun = session.harness === "app" ? "session" : "workspace";
  return `${role} ${noun} ${session.handle} (${session.sessionId})`;
}

/**
 * The packet the reviewer reads — every item `skills/loop/reference/reviewer.md` lists, composed from the
 * answer's own bytes, and nothing the answer's author wrote about it.
 *
 * Markdown rather than JSON because a reviewer is an agent reading a page, and the one thing it must get
 * exactly right — the digest — is quoted in a fenced block it can copy. The answer itself is embedded as the
 * exact JSON the digest was computed over, so "verbatim" is literal.
 *
 * @param answer the composed answer, already parsed through the same schema the door uses
 * @param answerDigest the digest the door will bind the verdict to
 * @param askIdentity the ask's own channel and thread — the conversation the question came from, which is
 *   ALWAYS in scope as evidence (measured: a reviewer pointed only at provider records marked a
 *   claim unverifiable whose proof was a message in the ask's own thread)
 * @param askPermalink the live thread's permalink, when known — the reviewer reads it with `slack read-thread`
 * @param authorSession how the answer's author is named — what the verdict must carry as `authorSession`
 * @param briefPath the brief file whose `routingInput.ownerDirectives` holds the owner's current rulings
 * @param carriedReads what the PREVIOUS round settled that rests on LIVE state and recorded its read for, so a
 *   re-review re-runs one read rather than rediscovering the claim
 * @param carriedSettled what the PREVIOUS round settled that rests on the answer's own bytes, so a re-review
 *   inspects it rather than re-deriving it
 * @param changes which paths of the answer moved since the last verdict, computed by code from the two answers —
 *   `undefined` when there is nothing sound to compare against, which makes a re-review a full one
 * @param clock when round 1 of this ask opened and when this round's reviewer was booted — the packet's clock
 * @param carriedUnresolved what the PREVIOUS round left high-impact and unresolved, so a re-review continues
 *   that list rather than deriving a fresh and different one (`reviewRounds.ts`)
 * @param decision the decision that dispatched the answer — its `needs` are the sanctioned live-read plan
 * @param ownerDirectiveCount how many owner directives the brief carries, so an empty set reads as checked
 * @param question the question as asked
 * @param reviewerSession how the reviewer is named — what the verdict must carry as `reviewerSession`
 * @param round which round of review this is for the ask, 1-based — past `REVIEW_ROUND_CAP` it narrows what a
 *   newly-found problem in unrequested scope is allowed to escalate to
 * @param verdictPath where the reviewer must write its verdict
 * @param voicePrinciples the owner's binding voice rules from the brief's profile, NAMED so each is a claim
 *   the reviewer classifies — a rule pointed at instead of named is a rule not checked
 * @returns the packet text
 */
export function reviewerPacket({
  answer,
  answerDigest,
  askIdentity,
  askPermalink,
  authorSession,
  briefPath,
  carriedReads,
  carriedSettled,
  carriedUnresolved,
  changes,
  clock,
  decision,
  images,
  ownerDirectiveCount,
  question,
  reviewerSession,
  round,
  verdictPath,
  voicePrinciples,
}: {
  answer: AnswerFormAnswer;
  answerDigest: string;
  askIdentity: AskIdentity;
  askPermalink: string | undefined;
  authorSession: string;
  briefPath: string;
  carriedReads: readonly ReReadClaim[];
  carriedSettled: readonly SettledClaim[];
  carriedUnresolved: readonly string[];
  changes: readonly AnswerChange[] | undefined;
  clock: { readonly reviewStartedAt: string | undefined; readonly spawnedAt: string };
  decision: RespondDecision;
  images: readonly ReviewPacketImage[];
  ownerDirectiveCount: number;
  question: string;
  reviewerSession: string;
  round: number;
  verdictPath: string;
  voicePrinciples: readonly string[];
}): string {
  return [
    ...packetOpeningSections({ images, question }),
    ...roundTermsLines({ carriedUnresolved, clock, round }),
    ...packetAnswerSections({ answer, answerDigest, askIdentity, askPermalink, question }),
    ...packetEvidenceSections({ answer, briefPath, decision, ownerDirectiveCount, voicePrinciples }),
    // AFTER the answer and the evidence, never before: prior conclusions read first anchor the reviewer.
    ...carriedRoundLines({ carriedReads, carriedSettled, changes, round }),
    ...packetVerdictSection({
      answerDigest,
      authorSession,
      images,
      reviewerSession,
      round,
      supersedes: answer.supersedes,
      verdictPath,
      voiceRuleCount: voicePrinciples.length,
    }),
  ].join("\n");
}

/**
 * The packet's opening: who the reviewer is, section 1's deliverable duty, the two image clauses, and between
 * them the question-keyed user-facing impact clause.
 *
 * 1b and 1c are separate sections and used to be one. 1b is a CEILING on what an ABSENT picture may cost,
 * because the composer's brief defaults to attaching one and a reviewer reading only that would start
 * failing correct answers. 1c is a CHECK on every picture that is PRESENT, and carries no ceiling at all —
 * the half that is absent when two unreadable screenshots ship through six clean
 * rounds. See `./visualEvidenceGuidance.js` and `./reviewImageSection.js`; the question-keyed user-facing impact
 * clause between them is `./userFacingImpactGuidance.js`'s, read before 1c so the reviewer knows whose screen to
 * look for.
 *
 * @param images the resolved attachment inventory, which decides whether 1c renders at all
 * @param question the question as asked, which decides what section 1 demands
 * @returns the opening's lines, in order
 */
function packetOpeningSections({
  images,
  question,
}: {
  images: readonly ReviewPacketImage[];
  question: string;
}): readonly string[] {
  return [
    "# Review packet — composed by `slopweaver turn review`, not by the answer's author",
    "",
    "You are the independent reviewer of ONE composed Slack answer. This packet was assembled by code from the",
    "answer's own bytes; the session that wrote the answer did not write a word of it, and you have not seen",
    "that session's reasoning on purpose. Judge the answer against the evidence, not against its confidence.",
    "",
    ...coreDeliverableReviewLines({ question }),
    ...reviewImageClauseLines({ question }),
    ...reviewImageSectionLines({ images }),
  ];
}

/** Sections 2–4 of the packet: the question, the answer verbatim, and the digest. */
function packetAnswerSections({
  answer,
  answerDigest,
  askIdentity,
  askPermalink,
  question,
}: {
  answer: AnswerFormAnswer;
  answerDigest: string;
  askIdentity: AskIdentity;
  askPermalink: string | undefined;
  question: string;
}): readonly string[] {
  const thread =
    askPermalink === undefined
      ? `The live thread: channel ${askIdentity.channel}, thread ${askIdentity.threadTs} (ask ${askIdentity.messageTs}) — ` +
        "resolve its permalink and read it with `slopweaver slack read-thread <permalink> --json`."
      : `The live thread: ${askPermalink} — read it with \`slopweaver slack read-thread ${askPermalink} --json\`.`;
  return [
    "## 2. The question, as asked",
    "",
    question,
    "",
    thread,
    "That conversation is ALWAYS in scope as evidence: the message that proves or breaks a claim is often in the",
    "thread the question came from, not in any cited record.",
    "",
    "## 3. The composed answer, verbatim",
    "",
    "```json",
    JSON.stringify(answer, null, 2),
    "```",
    "",
    "## 4. The digest your verdict binds to",
    "",
    "```",
    answerDigest,
    "```",
    "",
    "Copy it exactly. The door re-computes it from the answer after parsing, so this is the only correct value —",
    "never a `sha256sum` of a file.",
    "",
  ];
}

/**
 * The one line sent into the freshly booted reviewer workspace.
 *
 * @param packetPath the packet the reviewer reads
 * @param verdictPath where the reviewer writes
 * @returns the pickup line
 */
export function reviewerPickupPrompt({ packetPath, verdictPath }: { packetPath: string; verdictPath: string }): string {
  return (
    "You are the independent reviewer of one composed Slack answer, in a fresh visible session. Read " +
    `${packetPath} in full — it was composed by code, not by the answer's author — verify its claims against ` +
    `the evidence, and write your verdict JSON to ${verdictPath} exactly as the packet describes. Post nothing.`
  );
}
