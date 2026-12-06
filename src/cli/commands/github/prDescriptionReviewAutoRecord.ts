/**
 * `github pr review-prepare` records every concluded, unrecorded earlier description review on the same repository
 * and head branch before it builds the next packet — BROKEN verdicts included.
 *
 * Why it exists: the unit carry (`../../../outbound/github/descriptionReviewUnitCarry.ts`) runs only inside
 * `review-record` and reads only recorded receipts, while a seat records a review only when it opens the write.
 * Measured over one day's store: all 18 BROKEN passes went unrecorded and only the 4 CLEAN ones were kept, so no
 * fresh pass ever had a source, and a seat fixing one finding met a fresh finding on a unit an earlier pass had held.
 *
 * Each preparation's verdict is found through the attempt register (`../../../codex/reviewAttemptStore.ts`), keyed by
 * the packet diff's digest, which `packetCommitFacts` reproduces exactly as `review-record` checks it, and recorded
 * through the same `recordDescriptionReview` the verb runs, so binding, ledger checks, the carry and the receipt write
 * are never duplicated. Nothing here refuses the prepare: a pass that cannot be recorded is named and skipped.
 *
 * Residue, stated: a pass concluding after this scan waits for the next prepare; a preparation older than a receipt
 * already recorded on the branch is named superseded and left unrecorded, since recording it now would rank it as the
 * newest review; a Claude fallback review is the reviewing session's to record, so it is named and left for that
 * session; a preparation before schema 11 records no branch and is never selected.
 */
import { join } from "node:path";

import { readConcludedReviewAttempt } from "../../../codex/reviewAttemptStore.js";
import type { ConcludedReviewAttempt } from "../../../codex/reviewAttempts.js";
import { readEveryReceipt } from "../../../outbound/github/descriptionReviewReceiptListing.js";
import {
  PACKET_REPO_DIRNAME,
  packetCommitFacts,
  preparationsDirectory,
} from "../../../outbound/github/descriptionReviewStore.js";
import {
  DESCRIPTION_REVIEW_PROPERTY_ID,
  type DescriptionReviewPreparation,
} from "../../../outbound/github/descriptionReviewTypes.js";
import {
  readStoredPreparations,
  unrecordedBranchPreparations,
} from "../../../outbound/github/descriptionReviewUnrecorded.js";
import { stateHomePaths } from "../../../stateHome.js";
import { type GithubPrDescriptionReviewDeps, recordDescriptionReview } from "./prDescriptionReviewRun.js";

/** What happened to one earlier preparation on the branch. */
export type PriorReviewRecording =
  | {
      readonly kind: "recorded";
      readonly preparationId: string;
      readonly reviewId: string;
      readonly receiptId: string;
      readonly verdict: "CLEAN" | "BROKEN";
      readonly carried: number;
    }
  | { readonly kind: "no-verdict"; readonly preparationId: string }
  | { readonly kind: "superseded"; readonly preparationId: string }
  | { readonly kind: "fallback"; readonly preparationId: string; readonly reviewId: string }
  | { readonly kind: "unrecordable"; readonly preparationId: string; readonly reason: string };

/**
 * A concluded Claude fallback review left for the session that took it. `review-record`'s freshness check compares the
 * recording session with the packet's preparer only, so a third session recording it would pass that check while
 * crediting itself with another session's review: the attempt's own reviewer kind is what decides it here.
 *
 * @param attempt the attempt the register says concluded
 * @param preparationId the preparation the attempt reviewed
 * @returns the `fallback` outcome for a Claude fallback attempt, or undefined for a Codex one, which any session records
 */
export function fallbackHeldFor({
  attempt,
  preparationId,
}: {
  attempt: ConcludedReviewAttempt;
  preparationId: string;
}): PriorReviewRecording | undefined {
  if (attempt.reviewer !== "claude-fallback") {
    return undefined;
  }
  return { kind: "fallback", preparationId, reviewId: attempt.attemptId };
}

/** Record one preparation's concluded review, or say why it was not recorded. */
async function recordOnePreparation({
  deps,
  home,
  preparation,
}: {
  deps: GithubPrDescriptionReviewDeps;
  home: string;
  preparation: DescriptionReviewPreparation;
}): Promise<PriorReviewRecording> {
  const { preparationId } = preparation;
  const repoRoot = join(preparationsDirectory({ home }), preparationId, PACKET_REPO_DIRNAME);
  const facts = packetCommitFacts({ baseSha: preparation.baseSha, headSha: preparation.headSha, repoRoot });
  if (facts.isErr()) {
    return { kind: "unrecordable", preparationId, reason: facts.error.message };
  }
  const attempt = readConcludedReviewAttempt({
    key: { diffSha256: facts.value.diffSha256, propertyId: DESCRIPTION_REVIEW_PROPERTY_ID },
    orchestrationRoot: stateHomePaths({ home }).orchestration,
  });
  if (attempt.isErr()) {
    return { kind: "unrecordable", preparationId, reason: attempt.error.message };
  }
  if (attempt.value === undefined) {
    return { kind: "no-verdict", preparationId };
  }
  const held = fallbackHeldFor({ attempt: attempt.value, preparationId });
  if (held !== undefined) {
    return held;
  }
  const reviewId = attempt.value.attemptId;
  const recorded = await recordDescriptionReview({ deps, home, reviewId });
  if (recorded.isErr()) {
    return { kind: "unrecordable", preparationId, reason: recorded.error.message };
  }
  const { receipt } = recorded.value;
  const carried = "carriedUnits" in receipt ? receipt.carriedUnits.length : 0;
  return { carried, kind: "recorded", preparationId, receiptId: receipt.receiptId, reviewId, verdict: receipt.verdict };
}

/**
 * Record every concluded, unrecorded earlier review on one repository and head branch, oldest first, so each one's
 * carry reads the receipt recorded before it. Never refuses: a store that does not read is one `unrecordable` line.
 *
 * @param deps the injected edges `review-record` runs over
 * @param home the state home holding the preparations, receipts and attempt register
 * @param repository the repository the new packet is for
 * @param headBranch the head branch the new packet is for, matched exactly
 * @returns one outcome per earlier unrecorded preparation on the branch
 */
export async function recordConcludedBranchReviews({
  deps,
  home,
  repository,
  headBranch,
}: {
  deps: GithubPrDescriptionReviewDeps;
  home: string;
  repository: string;
  headBranch: string;
}): Promise<readonly PriorReviewRecording[]> {
  const receipts = readEveryReceipt({ home });
  if (receipts.isErr()) {
    return [{ kind: "unrecordable", preparationId: "(the receipt store)", reason: receipts.error.message }];
  }
  const { preparations } = readStoredPreparations({ home });
  const selected = unrecordedBranchPreparations({
    headBranch,
    preparations,
    receipts: receipts.value.receipts,
    repository,
  });
  const outcomes: PriorReviewRecording[] = selected.superseded.map((one) => ({
    kind: "superseded",
    preparationId: one.preparationId,
  }));
  const ordered = { ...deps, nowIso: strictlyLaterClock({ nowIso: deps.nowIso }) };
  for (const preparation of selected.toRecord) {
    outcomes.push(await recordOnePreparation({ deps: ordered, home, preparation }));
  }
  return outcomes;
}

/**
 * A clock that never answers the same instant twice or goes back. The unit carry ranks sources by `recordedAtIso`
 * and breaks a tie on the random receipt id, so two passes recorded in the same millisecond could rank the older one
 * newest; one millisecond past the last answer keeps the recording order the ranking order.
 *
 * @param nowIso the wall clock it reads
 * @returns the clock, each answer strictly later than the one before
 */
export function strictlyLaterClock({ nowIso }: { nowIso: () => string }): () => string {
  let last: string | undefined;
  return () => {
    const read = nowIso();
    const answer =
      last !== undefined && Date.parse(read) <= Date.parse(last) ? new Date(Date.parse(last) + 1).toISOString() : read;
    last = answer;
    return answer;
  };
}

/**
 * The lines `review-prepare` prints for what it recorded first: none when nothing on the branch was unrecorded, and
 * nothing for a preparation whose review has not concluded, since there is nothing to record there yet.
 *
 * @returns one line per recorded, superseded, fallback-held or unrecordable preparation
 */
export function priorReviewRecordingLines({
  outcomes,
}: {
  outcomes: readonly PriorReviewRecording[];
}): readonly string[] {
  return outcomes.flatMap((one): readonly string[] => {
    switch (one.kind) {
      case "recorded": {
        return [
          `description review: recorded earlier pass ${one.reviewId} (preparation ${one.preparationId}) as receipt ` +
            `${one.receiptId}, ${one.verdict}, ${String(one.carried)} unit(s) carried, so the next review carries from it`,
        ];
      }
      case "no-verdict": {
        return [];
      }
      case "superseded": {
        return [
          `description review: left preparation ${one.preparationId} unrecorded: a receipt recorded later on this branch ` +
            "supersedes it, and recording it now would rank it as the newest review",
        ];
      }
      case "fallback": {
        return [
          `description review: left Claude fallback review ${one.reviewId} (preparation ${one.preparationId}) for the ` +
            `session that took it to record: \`github pr review-record --review ${one.reviewId}\` there`,
        ];
      }
      case "unrecordable": {
        return [`description review: could not record the review of preparation ${one.preparationId}: ${one.reason}`];
      }
      default: {
        const unknown: never = one;
        return unknown;
      }
    }
  });
}
