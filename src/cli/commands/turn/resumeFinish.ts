/**
 * `turn resume`'s FINISH mode (`--dispatch <id> --answer <file>`): validate the worker's answer against its
 * dispatch, and on a pass leave the draft's checkpoint, the durable READY marker and the printed marker line.
 * `./resume.ts`'s header carries why a validate refusal is "not yet" and never the FAILED ending.
 */
import { logger } from "../../../lib/logger.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import { checkpointDraftBestEffort } from "../../../live/turn/checkpointStore.js";
import {
  askIdentityFromDispatchId,
  type FreshDispatchRecord,
  TURN_FAILED_MARKER,
  TURN_READY_MARKER,
} from "../../../live/turn/dispatch.js";
import { answerDigestOf } from "../../../live/turn/poster.js";
import { firstDraftReviewLines } from "../../../live/turn/reviewObligations.js";
import { effectiveLeaseExpiresAt } from "../../../live/turn/tier.js";
import { writeTurnMarker } from "../../../live/turn/turnMarkerStore.js";
import type { AnswerFormAnswer } from "../../../outbound/assistant/answerForm.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { refuse } from "./core.js";
import { answerFreezeRefusal, refuseComposeTime, validatedAnswer } from "./resumeAnswerChecks.js";
import { currentRecordOrReason, firstAnswerOf, ignoredNow, type ResumeContext } from "./resumeReads.js";

/**
 * Why a FINISH cannot even begin — the token, the ignore lists and the dispatch record, each a terminal
 * refusal printed as a `TURN_FAILED` marker line rather than a compose-time "not yet". A store that cannot be read
 * is printed the same way: nothing can be validated against a record that cannot be read.
 *
 * @param context the dispatch token, home and stores
 * @returns the ask and its current-generation record, or `undefined` once the marker line has been printed
 */
async function finishEntrance({
  context,
}: {
  context: ResumeContext;
}): Promise<{ readonly askIdentity: AskIdentity; readonly record: FreshDispatchRecord } | undefined> {
  const { dispatchId, home, stores } = context;
  const failed = ({ reason }: { reason: string }): void => {
    logger.out({ line: `${TURN_FAILED_MARKER} ${JSON.stringify({ dispatchId, reason })}` });
  };
  const askIdentity = askIdentityFromDispatchId({ dispatchId });
  if (askIdentity === undefined) {
    failed({ reason: "not a token this build minted" });
    return undefined;
  }
  const ignored = await ignoredNow({ askIdentity, home, stores });
  if (ignored.isErr()) {
    failed({ reason: ignored.error });
    return undefined;
  }
  if (ignored.value !== undefined) {
    failed({
      reason:
        ignored.value.kind === "ask"
          ? "this exact ask is now permanently ignored"
          : "this conversation is now permanently ignored",
    });
    return undefined;
  }
  const record = await currentRecordOrReason({ askIdentity, context });
  if (record.isErr()) {
    failed({ reason: record.error });
    return undefined;
  }
  return { askIdentity, record: record.value };
}

/**
 * The `--dispatch <id> --answer <file>` FINISH mode: validate, print one marker line, stop.
 *
 * @param answerPath the worker's own answer file
 * @param context the dispatch token, home and stores
 * @param editReason why a posted answer is being edited, when the caller gave `--edit-reason`
 * @returns the process exit code
 */
export async function runFinish({
  answerPath,
  context,
  editReason,
}: {
  answerPath: string;
  context: ResumeContext;
  editReason: string | undefined;
}): Promise<number> {
  const { dispatchId, home, stores } = context;
  const entrance = await finishEntrance({ context });
  if (entrance === undefined) {
    return EXIT_ERROR;
  }
  const { askIdentity, record } = entrance;
  const checked = validatedAnswer({ answerPath, decision: record.decision, home, path: record.briefPath });
  if (checked.isErr()) {
    return refuseComposeTime({ answerPath, dispatchId, home, reason: checked.error.message });
  }
  const { answer, answerText, question } = checked.value;
  const firstAnswer = await firstAnswerOf({ askIdentity, context });
  if (firstAnswer.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [firstAnswer.error] });
  }
  const frozen = await answerFreezeRefusal({
    answerDigest: answerDigestOf({ answer }),
    askIdentity,
    editReason,
    home,
    leaseExpiresAt: effectiveLeaseExpiresAt({ activeDispatch: record, firstAnswer: firstAnswer.value }),
    postedDigest: firstAnswer.value?.answerDigest,
    turnRecords: stores.turnRecords,
  });
  if (frozen !== undefined) {
    return refuse({ code: EXIT_ERROR, errors: frozen });
  }
  return recordValidated({
    answer,
    answerPath,
    answerText,
    askIdentity,
    context,
    leaseExpiresAt: record.leaseExpiresAt,
    question,
  });
}

/**
 * What a PASSING validate leaves behind: the draft's own bytes in the ask's record set, the durable READY
 * marker, and the printed marker line.
 *
 * The two records are not the same insurance and both are written. The marker records WHERE the worker put
 * its answer; the checkpoint records WHAT it said. Measured on one ask:
 * `answerPath` was a session scratchpad that no longer exists, so a turn that died with two
 * reviewer rounds behind it left a marker pointing at nothing. See `../../../live/turn/checkpoint.ts`.
 *
 * The checkpoint goes FIRST and cannot fail this verb — see `../../../live/turn/checkpointStore.ts`'s header
 * for why refusing a valid answer over its own insurance would cause the outcome it exists to prevent. The
 * READY marker can: a marker the store refused is not recorded, and printing the line anyway would leave the
 * sweep with no durable completion to read.
 *
 * @param answer the parsed answer, for the digest a review round will bind to
 * @param answerPath the worker's own path, which the marker records
 * @param answerText the bytes exactly as the worker wrote them
 * @param askIdentity the exact ask
 * @param context the dispatch token, home and stores
 * @param leaseExpiresAt this dispatch generation's own token
 * @param question the brief's question, which the pre-review checklist names its artifacts from
 * @returns the process exit code
 */
async function recordValidated({
  answer,
  answerPath,
  answerText,
  askIdentity,
  context,
  leaseExpiresAt,
  question,
}: {
  answer: AnswerFormAnswer;
  answerPath: string;
  answerText: string;
  askIdentity: AskIdentity;
  context: ResumeContext;
  leaseExpiresAt: string;
  question: string;
}): Promise<number> {
  const { dispatchId, home, stores } = context;
  const acceptedAtIso = new Date().toISOString();
  await checkpointDraftBestEffort({
    answerText,
    askIdentity,
    atIso: acceptedAtIso,
    digest: answerDigestOf({ answer }),
    dispatchId,
    home,
    leaseExpiresAt,
    turnRecords: stores.turnRecords,
  });
  const written = await writeTurnMarker({
    askIdentity,
    home,
    marker: { answerPath, dispatchId, kind: "ready", leaseExpiresAt, recordedAtIso: acceptedAtIso },
    turnRecords: stores.turnRecords,
  });
  if (written.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [written.error.message] });
  }
  // The reviewer's standing checks, at the one moment the worker holds a draft and has not yet spent a round
  // on it (`../../../live/turn/reviewObligations.ts`). BEFORE the marker, so the marker stays the last line a
  // screen read finds (`../../../live/turn/dispatch.ts`'s `lastMarkerPayload`).
  for (const line of firstDraftReviewLines({ question })) {
    logger.out({ line });
  }
  logger.out({ line: `${TURN_READY_MARKER} ${JSON.stringify({ answerPath, dispatchId })}` });
  return EXIT_OK;
}
