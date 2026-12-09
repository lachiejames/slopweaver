/**
 * The two attempts a ledger-contracted review gets over one exact diff, shared by Codex and the visible-Claude
 * fallback: an INITIAL attempt, and one INCOMPLETE-RETRY admitted only after the initial came back without a verdict
 * and only when the retry names it. Pure; `./reviewAttemptStore.ts` holds the claims.
 *
 * Why it exists: INCOMPLETE (`./reviewEvidenceLedger.ts`) is no verdict, so the ordinary duplicate gate
 * (`./duplicate.ts`) would let the same packet be asked again and again, and an answer that read as BROKEN but left a
 * unit out would buy its author a free second opinion each time. Under this register a packet is asked at most
 * twice, the second time only because the first was INCOMPLETE, so no CLEAN, BROKEN, second INCOMPLETE, concurrent
 * retry or switch between Codex and the fallback opens a third attempt.
 *
 * The key is the diff's sha256 and the property id, NOT the pass id: a description packet's command always says
 * `r1`, and a key carrying the pass would let `r2` over the same bytes open a fresh pair of attempts.
 *
 * A slot whose pass ended with neither a verdict nor an INCOMPLETE (a transport fault, a cap, a timeout, an answer
 * that failed the shared shape) is RELEASED: the reviewer, not the author, produced nothing a verdict could be read
 * from, so it is not an attempt. One whose claimant died before settling is released the same way, read by
 * the claimant's pid AND its start stamp so a reused pid never holds a slot. Residue, stated: a claimant killed after
 * its pass streamed an answer but before it settled leaves a released slot, so that answer was seen and the slot
 * re-opens; the pass's own artifact still records it.
 */
import { err, ok, type Result } from "../lib/result.js";

/** The exact question two attempts share: one diff, one property. */
export interface ReviewAttemptKey {
  readonly diffSha256: string;
  readonly propertyId: string;
}

/** Which of the two attempts a claim holds. */
export type ReviewAttemptSlot = "initial" | "incomplete-retry";

/** How a settled attempt ended: a verdict, or a well-formed answer short of its ledger. */
export type ReviewAttemptOutcome = "conclusive" | "incomplete";

/** One slot's claim, as its file holds it. */
export interface ReviewAttemptClaim {
  readonly schemaVersion: 1;
  readonly key: ReviewAttemptKey;
  readonly slot: ReviewAttemptSlot;
  readonly reviewer: "codex" | "claude-fallback";
  readonly claimedAtIso: string;
  /**
   * This claim's own id, so a settle or release matches the claim it took and never a later one at the same address;
   * absent only on a claim written before it existed.
   */
  readonly claimId?: string;
  /**
   * The process holding a Codex attempt while it runs; null for a fallback attempt, which is prepared by one process
   * and recorded by another, so it stays pending until its record settles it.
   */
  readonly claimantPid: number | null;
  /** The claimant's start stamp, so a pid the OS reused never reads as the claimant. */
  readonly claimantStart: string | undefined;
  /** Absent while the attempt runs. */
  readonly settled?: { readonly attemptId: string; readonly outcome: ReviewAttemptOutcome; readonly atIso: string };
}

/** A slot as admission reads it: empty, held by a live claimant, released by a dead one, or settled. */
export type ReviewAttemptSlotState =
  | { readonly kind: "empty" }
  | { readonly kind: "running"; readonly claim: ReviewAttemptClaim }
  | { readonly kind: "abandoned"; readonly claim: ReviewAttemptClaim }
  | { readonly kind: "settled"; readonly claim: ReviewAttemptClaim };

/** Why an attempt is refused, one variant per reason a caller acts on differently. */
export type ReviewAttemptError =
  | { readonly code: "ATTEMPT_RUNNING"; readonly message: string; readonly slot: ReviewAttemptSlot }
  | { readonly code: "ATTEMPT_CONCLUDED"; readonly message: string; readonly attemptId: string }
  | { readonly code: "RETRY_NOT_NAMED"; readonly message: string; readonly incompleteId: string }
  | { readonly code: "NOTHING_TO_RETRY"; readonly message: string }
  | { readonly code: "ATTEMPTS_SPENT"; readonly message: string; readonly attemptIds: readonly string[] }
  | { readonly code: "ATTEMPT_STATE_UNREADABLE"; readonly message: string; readonly path: string }
  | { readonly code: "ATTEMPT_STORE_UNAVAILABLE"; readonly message: string }
  | { readonly code: "ATTEMPT_CLAIM_LOST"; readonly message: string; readonly slot: ReviewAttemptSlot };

/** The {@link ReviewAttemptError} factories. */
export const ReviewAttemptErrors = {
  claimLost: ({ slot }: { slot: ReviewAttemptSlot }): ReviewAttemptError => ({
    code: "ATTEMPT_CLAIM_LOST",
    message: `the ${slot} claim this attempt held is no longer in the register — already settled or released, or replaced by a later claim — so nothing was changed`,
    slot,
  }),
  concluded: ({ attemptId }: { attemptId: string }): ReviewAttemptError => ({
    attemptId,
    code: "ATTEMPT_CONCLUDED",
    message: `this diff and property already have a verdict, attempt ${attemptId}; an INCOMPLETE retry is the only second attempt, and a verdict is final`,
  }),
  nothingToRetry: (): ReviewAttemptError => ({
    code: "NOTHING_TO_RETRY",
    message:
      "--retry-after-incomplete names an attempt, but this diff and property have no INCOMPLETE attempt to retry; drop the flag to take the first attempt",
  }),
  retryNotNamed: ({ incompleteId }: { incompleteId: string }): ReviewAttemptError => ({
    code: "RETRY_NOT_NAMED",
    incompleteId,
    message: `attempt ${incompleteId} came back without a verdict; its one retry runs over the same packet with --retry-after-incomplete ${incompleteId}`,
  }),
  running: ({ slot }: { slot: ReviewAttemptSlot }): ReviewAttemptError => ({
    code: "ATTEMPT_RUNNING",
    message: `the ${slot} attempt over this diff and property is still running under a live process; wait for it to settle`,
    slot,
  }),
  spent: ({ attemptIds }: { attemptIds: readonly string[] }): ReviewAttemptError => ({
    attemptIds,
    code: "ATTEMPTS_SPENT",
    message: `both attempts over this diff and property are spent (${attemptIds.join(", ")}); a changed description is a new packet`,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): ReviewAttemptError => ({
    code: "ATTEMPT_STORE_UNAVAILABLE",
    message: `the store could not ${doing} (${reason}), so no attempt is admitted until it can`,
  }),
  unreadable: ({ path, why }: { path: string; why: string }): ReviewAttemptError => ({
    code: "ATTEMPT_STATE_UNREADABLE",
    message: `the attempt register at ${path} cannot be read (${why}), so no attempt is admitted until it is`,
    path,
  }),
} as const;

/**
 * What admission allows: a claim on one slot. An abandoned claim is never removed; the store stacks the new claim
 * above it.
 */
export interface ReviewAttemptAdmission {
  readonly slot: ReviewAttemptSlot;
}

/** Admission for the retry slot, once the initial is known to have ended without a verdict. */
function retryAdmission({
  incompleteId,
  retry,
  requestedRetryOf,
}: {
  incompleteId: string;
  retry: ReviewAttemptSlotState;
  requestedRetryOf: string | undefined;
}): Result<ReviewAttemptAdmission, ReviewAttemptError> {
  if (requestedRetryOf !== incompleteId) {
    return err(ReviewAttemptErrors.retryNotNamed({ incompleteId }));
  }
  switch (retry.kind) {
    case "empty":
    case "abandoned":
      return ok({ slot: "incomplete-retry" });
    case "running":
      return err(ReviewAttemptErrors.running({ slot: "incomplete-retry" }));
    case "settled":
      return err(ReviewAttemptErrors.spent({ attemptIds: [incompleteId, retry.claim.settled!.attemptId] }));
    default: {
      const unreachable: never = retry;
      return unreachable;
    }
  }
}

/**
 * Whether one more attempt over this diff and property may run, and in which slot.
 *
 * @param initial the initial slot as it stands
 * @param retry the retry slot as it stands
 * @param requestedRetryOf the INCOMPLETE attempt id the caller says it retries, or undefined for a first attempt
 * @returns the slot to claim, or why no attempt may run
 */
export function decideReviewAttemptAdmission({
  initial,
  retry,
  requestedRetryOf,
}: {
  initial: ReviewAttemptSlotState;
  retry: ReviewAttemptSlotState;
  requestedRetryOf: string | undefined;
}): Result<ReviewAttemptAdmission, ReviewAttemptError> {
  if (initial.kind === "running") {
    return err(ReviewAttemptErrors.running({ slot: "initial" }));
  }
  if (initial.kind === "empty" || initial.kind === "abandoned") {
    if (requestedRetryOf !== undefined) {
      return err(ReviewAttemptErrors.nothingToRetry());
    }
    return ok({ slot: "initial" });
  }
  const settled = initial.claim.settled!;
  if (settled.outcome === "conclusive") {
    return err(ReviewAttemptErrors.concluded({ attemptId: settled.attemptId }));
  }
  return retryAdmission({ incompleteId: settled.attemptId, requestedRetryOf, retry });
}

/**
 * How a finished Codex pass settles its slot: a verdict is conclusive, a ledger shortfall incomplete, and every other
 * ending releases the slot.
 *
 * @param outcome the pass outcome's kind and, for a no-verdict, its reason
 * @returns the settled outcome, or `release` when the pass produced neither
 */
export function attemptOutcomeOf({
  outcome,
}: {
  outcome:
    | { readonly kind: "answered" }
    | { readonly kind: "no-verdict"; readonly reason: string }
    | { readonly kind: "fatal" };
}): ReviewAttemptOutcome | "release" {
  if (outcome.kind === "answered") {
    return "conclusive";
  }
  if (outcome.kind === "no-verdict" && outcome.reason === "incomplete-evidence-ledger") {
    return "incomplete";
  }
  return "release";
}

/** The attempt that gave one diff and property its verdict, as the register settled it. */
export interface ConcludedReviewAttempt {
  /** The settled attempt's id: a Codex pass's artifact id, or a fallback request's id. */
  readonly attemptId: string;
  readonly reviewer: ReviewAttemptClaim["reviewer"];
}

/** The concluded attempt a slot holds, or undefined unless it settled with a verdict. */
function conclusiveClaimOf({ state }: { state: ReviewAttemptSlotState }): ConcludedReviewAttempt | undefined {
  if (state.kind !== "settled" || state.claim.settled?.outcome !== "conclusive") {
    return undefined;
  }
  return { attemptId: state.claim.settled.attemptId, reviewer: state.claim.reviewer };
}

/**
 * The attempt that concluded one diff and property: the retry when it concluded, else the initial when it did. A
 * running, abandoned, empty or INCOMPLETE-only register has no verdict, so it concludes nothing.
 *
 * @param initial the initial slot as it stands
 * @param retry the retry slot as it stands
 * @returns the concluded attempt, or undefined when there is no verdict
 */
export function concludedReviewAttemptOf({
  initial,
  retry,
}: {
  initial: ReviewAttemptSlotState;
  retry: ReviewAttemptSlotState;
}): ConcludedReviewAttempt | undefined {
  const retried = conclusiveClaimOf({ state: retry });
  if (retried !== undefined) {
    return retried;
  }
  return conclusiveClaimOf({ state: initial });
}
