/*
 * The reviewer's LAUNCH for `turn review`'s open mode: its plan, and the one launch that prepares it, writes its
 * packet and record at the prepared address, checks the packet's clock, then delivers the pickup. `./reviewOpen.ts`
 * decides whether a round may open and what it composes; its header carries why that order is the contract.
 */
import { readFileSync } from "node:fs";

import { opusSpawnEffort } from "../../../cmux/modelPin.js";
import { planReviewSession } from "../../../cmux/plan.js";
import { runningCheckoutBranch, runningCheckoutRoot } from "../../../lib/gitRepo.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { reviewerPickupPrompt } from "../../../live/turn/review.js";
import type { ReviewPaths } from "../../../live/turn/reviewDrop.js";
import { packetCarriesClock } from "../../../live/turn/reviewThroughput.js";
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import { type TurnCommandError, TurnCommandErrors } from "./errors.js";
import type { ReviewSubject } from "./reviewSubject.js";
import { launchTurnSession } from "./turnSessionHost.js";

/** Writes the packet and the record for the reviewer at its prepared address, answering the packet's path. */
export type RecordReviewer = (options: { reviewer: FreshVisibleSessionRef }) => Promise<Result<string, string>>;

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
 * The reviewer's packet and record, written at the address its harness prepared — then the packet's clock checked,
 * before a single character of the pickup is sent.
 *
 * Every failure is an `err`, never a throw: this runs inside the launcher's pre-delivery step, and an `err` there is
 * what makes the launcher send nothing (and, on the app, abort the prepared session).
 *
 * @param record writes the packet and the record for the reviewer at its prepared address
 * @param reviewer where the harness prepared the reviewer
 * @returns `ok` once both are stored, the packet is in the drop and carries its clock, or why the pickup must not
 *   be sent
 */
async function recordBeforePickup({
  record,
  reviewer,
}: {
  record: RecordReviewer;
  reviewer: FreshVisibleSessionRef;
}): Promise<Result<void, TurnCommandError>> {
  const written = await record({ reviewer });
  if (written.isErr()) {
    return err(TurnCommandErrors.reviewerBootFailed({ cause: `its record could not be written: ${written.error}` }));
  }
  const packetPath = written.value;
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
export async function launchReviewer({
  home,
  plan,
  record,
  subject,
}: {
  home: string;
  plan: ReturnType<typeof planReviewSession>;
  record: RecordReviewer;
  subject: ReviewSubject;
}): Promise<Result<FreshVisibleSessionRef, TurnCommandError>> {
  const refusal: { error: TurnCommandError | undefined } = { error: undefined };
  const launch = await launchTurnSession({
    beforeDelivery: async ({ session }) => {
      const written = await recordBeforePickup({ record, reviewer: session });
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

/**
 * The reviewer's plan for one subject — the current checkout, the pinned model, the pickup naming the packet.
 *
 * @param model the reviewer's pinned model
 * @param paths the ask's drop paths, which the pickup names
 * @param subject the ask, naming the host the reviewer runs on
 * @returns the plan the launcher opens the reviewer from
 */
export function reviewPlan({
  model,
  paths,
  subject,
}: {
  model: string;
  paths: ReviewPaths;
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
