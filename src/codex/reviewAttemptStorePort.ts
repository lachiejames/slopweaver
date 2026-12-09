/**
 * Where the two attempts of a ledger-contracted review are claimed: `codex_review_attempt` rows in the store, one per
 * claim, a slot's state its highest generation (`../store/schema/codexReviewAttempt.ts` carries the race argument).
 * The decision is `./reviewAttempts.ts`'s; this module is its shell, and every effect arrives through
 * {@link ReviewAttemptStoreSeams} so a unit test drives every branch over an in-memory fake. The Postgres half is
 * `./reviewAttemptStoreRows.ts`.
 *
 * A claim is the insert of the next generation, which does nothing on a conflict: a claimer that loses reads as
 * running. Settling updates the holding claim's own row; releasing deletes it, so the slot reads as the claim
 * before it. Both match the exact claim held as well as its address, because the next claimer reuses a released
 * generation: a stale handle changes nothing and says `ATTEMPT_CLAIM_LOST`. Reading and judging a slot is
 * `./reviewAttemptSlots.ts`'s: a row it cannot decode refuses rather than admitting, and an outage is
 * `ATTEMPT_STORE_UNAVAILABLE`, never an empty slot.
 */
import { randomUUID } from "node:crypto";

import { type IdentityOf, processIdentityOf } from "#lib/processIdentity.js";
import { err, ok, type Result } from "#lib/result.js";

import { withStoreConnection } from "../store/withConnection.js";
import { claimLocation, readSlot, readSlots } from "./reviewAttemptSlots.js";
import {
  type ConcludedReviewAttempt,
  concludedReviewAttemptOf,
  decideReviewAttemptAdmission,
  type ReviewAttemptAdmission,
  type ReviewAttemptClaim,
  type ReviewAttemptError,
  ReviewAttemptErrors,
  type ReviewAttemptKey,
  type ReviewAttemptOutcome,
  type ReviewAttemptSlot,
} from "./reviewAttempts.js";

/** One slot's newest claim as the store holds it. */
export interface StoredClaimRow {
  readonly generation: number;
  readonly claim: unknown;
}

/** Where one claim row sits: its key, its slot and its generation. */
export interface ClaimAddress {
  readonly key: ReviewAttemptKey;
  readonly slot: ReviewAttemptSlot;
  readonly generation: number;
}

/** The row operations one open connection offers, and the handle that closes it. */
export interface ReviewAttemptRows {
  /** The slot's highest-generation claim, or undefined when it holds none. */
  readonly readNewest: (request: {
    readonly key: ReviewAttemptKey;
    readonly slot: ReviewAttemptSlot;
  }) => Promise<Result<StoredClaimRow | undefined, ReviewAttemptError>>;
  /** Insert a claim unless its address is taken; false when it was, which this claimer then lost. */
  readonly insert: (request: {
    readonly address: ClaimAddress;
    readonly claim: ReviewAttemptClaim;
  }) => Promise<Result<boolean, ReviewAttemptError>>;
  /**
   * Replace the claim at an address with its settled form, only while the address still holds `held` exactly;
   * false when it does not, so a stale handle changes nothing.
   */
  readonly settle: (request: {
    readonly address: ClaimAddress;
    readonly held: ReviewAttemptClaim;
    readonly claim: ReviewAttemptClaim;
  }) => Promise<Result<boolean, ReviewAttemptError>>;
  /**
   * Delete the claim at an address, so the slot reads as the claim before it, only while the address still holds
   * `held` exactly: a released generation is reused by the next claimer, and a stale release must not delete it.
   */
  readonly remove: (request: {
    readonly address: ClaimAddress;
    readonly held: ReviewAttemptClaim;
  }) => Promise<Result<boolean, ReviewAttemptError>>;
  readonly close: () => Promise<void>;
}

/** Every effect the store-backed register performs, injected so the orchestration is testable without one. */
export interface ReviewAttemptStoreSeams {
  readonly connect: (request: { readonly home: string }) => Promise<Result<ReviewAttemptRows, ReviewAttemptError>>;
  /** How a claimant's pid is judged now; production asks the OS, a test passes a fixture. */
  readonly identityOf: IdentityOf;
  /** This process's pid and start stamp, written into a Codex claim. */
  readonly self: () => { readonly pid: number; readonly start: string | undefined };
}

/** A held slot: settle it with what the attempt produced, or release it when it produced neither. */
export interface HeldReviewAttempt {
  readonly slot: ReviewAttemptSlot;
  readonly settle: (request: {
    readonly attemptId: string;
    readonly outcome: ReviewAttemptOutcome | "release";
    readonly atIso: string;
  }) => Promise<Result<undefined, ReviewAttemptError>>;
}

/** Every read and write of the review-attempt register. */
export interface ReviewAttemptPort {
  /** The attempt that concluded this diff and property, read without claiming anything. */
  readonly readConcluded: (request: {
    readonly home: string;
    readonly key: ReviewAttemptKey;
  }) => Promise<Result<ConcludedReviewAttempt | undefined, ReviewAttemptError>>;
  /** Claim the next attempt over this diff and property, or say why none may run. */
  readonly claim: (request: {
    readonly home: string;
    readonly key: ReviewAttemptKey;
    readonly reviewer: ReviewAttemptClaim["reviewer"];
    readonly requestedRetryOf: string | undefined;
    readonly nowIso: string;
  }) => Promise<Result<HeldReviewAttempt, ReviewAttemptError>>;
  /** Settle a pending fallback claim a different process took. */
  readonly settleClaimed: (request: {
    readonly home: string;
    readonly key: ReviewAttemptKey;
    readonly slot: ReviewAttemptSlot;
    readonly attemptId: string;
    readonly outcome: ReviewAttemptOutcome | "release";
    readonly atIso: string;
  }) => Promise<Result<true, ReviewAttemptError>>;
}

/**
 * Settle or release the claim `held` at `address`, refusing as `ATTEMPT_CLAIM_LOST` when the address no longer holds
 * it — settled or released already, or a later claimer reusing a released generation.
 */
async function concludeHeld({
  address,
  atIso,
  attemptId,
  held,
  outcome,
  rows,
}: {
  address: ClaimAddress;
  atIso: string;
  attemptId: string;
  held: ReviewAttemptClaim;
  outcome: ReviewAttemptOutcome | "release";
  rows: ReviewAttemptRows;
}): Promise<Result<undefined, ReviewAttemptError>> {
  const done =
    outcome === "release"
      ? await rows.remove({ address, held })
      : await rows.settle({ address, claim: { ...held, settled: { atIso, attemptId, outcome } }, held });
  if (done.isErr()) {
    return err(done.error);
  }
  return done.value ? ok(undefined) : err(ReviewAttemptErrors.claimLost({ slot: address.slot }));
}

/** The held slot a won claim answers: settling updates its row, releasing deletes it. */
function heldOver({
  address,
  claim,
  connect,
}: {
  address: ClaimAddress;
  claim: ReviewAttemptClaim;
  connect: () => Promise<Result<ReviewAttemptRows, ReviewAttemptError>>;
}): HeldReviewAttempt {
  return {
    settle: ({ atIso, attemptId, outcome }) =>
      withAttemptRows({
        body: (rows) => concludeHeld({ address, atIso, attemptId, held: claim, outcome, rows }),
        connect,
      }),
    slot: address.slot,
  };
}

/** Run one operation over a connection this function opens and always closes. */
async function withAttemptRows<T>({
  body,
  connect,
}: {
  body: (rows: ReviewAttemptRows) => Promise<Result<T, ReviewAttemptError>>;
  connect: () => Promise<Result<ReviewAttemptRows, ReviewAttemptError>>;
}): Promise<Result<T, ReviewAttemptError>> {
  return withStoreConnection<ReviewAttemptRows, T, ReviewAttemptError>({
    body,
    connect,
    unavailable: ({ cause, doing }) =>
      ReviewAttemptErrors.storeUnavailable({
        doing,
        reason: cause instanceof Error ? cause.message : "unknown failure",
      }),
  });
}

/** Admission decided over both slots, and the claim the admitted slot would take. */
async function admitted({
  key,
  requestedRetryOf,
  rows,
  seams,
}: {
  key: ReviewAttemptKey;
  requestedRetryOf: string | undefined;
  rows: ReviewAttemptRows;
  seams: ReviewAttemptStoreSeams;
}): Promise<Result<{ decision: ReviewAttemptAdmission; generation: number }, ReviewAttemptError>> {
  const slots = await readSlots({ identityOf: seams.identityOf, key, rows });
  if (slots.isErr()) {
    return err(slots.error);
  }
  const { initial, retry } = slots.value;
  return decideReviewAttemptAdmission({ initial: initial.state, requestedRetryOf, retry: retry.state }).map(
    (decision) => ({
      decision,
      generation: (decision.slot === "initial" ? initial.generation : retry.generation) + 1,
    }),
  );
}

/**
 * A review-attempt port whose authority is the store rows, over whichever seams it is handed.
 *
 * @param seams the effects — production's are `./reviewAttemptStoreRows.ts`'s `productionReviewAttemptSeams`
 * @returns the port
 */
export function storeReviewAttemptPort({ seams }: { seams: ReviewAttemptStoreSeams }): ReviewAttemptPort {
  return {
    claim: ({ home, key, nowIso, requestedRetryOf, reviewer }) => {
      const connect = () => seams.connect({ home });
      return withAttemptRows({
        body: async (rows) => {
          const decided = await admitted({ key, requestedRetryOf, rows, seams });
          if (decided.isErr()) {
            return err(decided.error);
          }
          const { decision, generation } = decided.value;
          const self = reviewer === "codex" ? seams.self() : undefined;
          const claim: ReviewAttemptClaim = {
            claimantPid: self === undefined ? null : self.pid,
            claimantStart: self?.start,
            claimedAtIso: nowIso,
            claimId: randomUUID(),
            key,
            reviewer,
            schemaVersion: 1,
            slot: decision.slot,
          };
          const address = { generation, key, slot: decision.slot };
          const inserted = await rows.insert({ address, claim });
          if (inserted.isErr()) {
            return err(inserted.error);
          }
          if (!inserted.value) {
            return err(ReviewAttemptErrors.running({ slot: decision.slot }));
          }
          return ok(heldOver({ address, claim, connect }));
        },
        connect,
      });
    },
    readConcluded: ({ home, key }) =>
      withAttemptRows({
        body: async (rows) =>
          (await readSlots({ identityOf: seams.identityOf, key, rows })).map(({ initial, retry }) =>
            concludedReviewAttemptOf({ initial: initial.state, retry: retry.state }),
          ),
        connect: () => seams.connect({ home }),
      }),
    settleClaimed: ({ atIso, attemptId, home, key, outcome, slot }) =>
      withAttemptRows({
        body: (rows) =>
          settlePendingFallback({ atIso, attemptId, identityOf: seams.identityOf, key, outcome, rows, slot }),
        connect: () => seams.connect({ home }),
      }),
  };
}

/**
 * Settle a slot a different process claimed: the fallback claims at prepare and settles at record. Only a pending
 * fallback claim for the same key and slot is settled; anything else is refused. A fallback claim names no pid, so
 * it never reads as abandoned and no later claim stacks above it. Residue, stated: a fallback request prepared and
 * never recorded holds its slot, so that packet takes no further attempt.
 */
async function settlePendingFallback({
  atIso,
  attemptId,
  identityOf,
  key,
  outcome,
  rows,
  slot,
}: {
  atIso: string;
  attemptId: string;
  identityOf: IdentityOf;
  key: ReviewAttemptKey;
  outcome: ReviewAttemptOutcome | "release";
  rows: ReviewAttemptRows;
  slot: ReviewAttemptSlot;
}): Promise<Result<true, ReviewAttemptError>> {
  const reading = await readSlot({ identityOf, key, rows, slot });
  if (reading.isErr()) {
    return err(reading.error);
  }
  const { generation, state } = reading.value;
  if (state.kind !== "running" || state.claim.reviewer !== "claude-fallback") {
    const why = `the ${slot} slot holds no pending fallback claim to settle`;
    return err(ReviewAttemptErrors.unreadable({ path: claimLocation({ key, slot }), why }));
  }
  const address = { generation, key, slot };
  const done = await concludeHeld({ address, atIso, attemptId, held: state.claim, outcome, rows });
  return done.map(() => true as const);
}

/**
 * This process's pid and its start stamp, the identity a Codex claim records.
 *
 * @returns the pid and the OS's start stamp for it
 */
export function currentProcessClaimant(): { readonly pid: number; readonly start: string | undefined } {
  return { pid: process.pid, start: processIdentityOf({ pid: process.pid }).start };
}
