/**
 * One review-attempt slot read off the store and judged: empty, running under a live claimant, abandoned by a dead
 * one, or settled. `./reviewAttemptStorePort.ts` decides admission and settling over what this answers, and a row
 * this module cannot decode refuses as `ATTEMPT_STATE_UNREADABLE` rather than reading as an empty slot.
 */
import { isRecord } from "#lib/parsers.js";
import type { IdentityOf } from "#lib/processIdentity.js";
import { err, ok, type Result } from "#lib/result.js";

import type { ReviewAttemptRows } from "./reviewAttemptStorePort.js";
import {
  type ReviewAttemptClaim,
  type ReviewAttemptError,
  ReviewAttemptErrors,
  type ReviewAttemptKey,
  type ReviewAttemptSlot,
  type ReviewAttemptSlotState,
} from "./reviewAttempts.js";

/**
 * Where a key's claims are named in a refusal: the table and the key, never a filesystem path.
 *
 * @param key the diff and property the slot belongs to
 * @param slot which of the two attempts
 * @returns the table and key, as one phrase
 */
export function claimLocation({ key, slot }: { key: ReviewAttemptKey; slot: ReviewAttemptSlot }): string {
  return `codex_review_attempt ${key.diffSha256}/${key.propertyId}/${slot}`;
}

/** Whether a settled block is one this register wrote. */
function isSettledBlock({ settled }: { settled: unknown }): boolean {
  if (settled === undefined) {
    return true;
  }
  return (
    isRecord(settled) &&
    typeof settled["attemptId"] === "string" &&
    (settled["outcome"] === "conclusive" || settled["outcome"] === "incomplete")
  );
}

/** Whether a stored value is a claim this register wrote for this key and slot. */
function isClaimFor({ value, key, slot }: { value: unknown; key: ReviewAttemptKey; slot: ReviewAttemptSlot }): boolean {
  if (!isRecord(value) || value["schemaVersion"] !== 1 || value["slot"] !== slot || !isRecord(value["key"])) {
    return false;
  }
  return (
    value["key"]["diffSha256"] === key.diffSha256 &&
    value["key"]["propertyId"] === key.propertyId &&
    (value["claimantPid"] === null || typeof value["claimantPid"] === "number") &&
    (value["claimId"] === undefined || typeof value["claimId"] === "string") &&
    (value["reviewer"] === "codex" || value["reviewer"] === "claude-fallback") &&
    isSettledBlock({ settled: value["settled"] })
  );
}

/** One slot as admission reads it, with the generation of its newest claim, -1 when it holds none. */
export interface SlotReading {
  readonly state: ReviewAttemptSlotState;
  readonly generation: number;
}

/**
 * One slot read and judged, a running claim by its claimant's pid and start stamp.
 *
 * @param identityOf how a claimant's pid is judged now
 * @param rows the open connection's row operations
 * @returns the slot's state and newest generation, or why it could not be read
 */
export async function readSlot({
  identityOf,
  key,
  rows,
  slot,
}: {
  identityOf: IdentityOf;
  key: ReviewAttemptKey;
  rows: ReviewAttemptRows;
  slot: ReviewAttemptSlot;
}): Promise<Result<SlotReading, ReviewAttemptError>> {
  const newest = await rows.readNewest({ key, slot });
  if (newest.isErr()) {
    return err(newest.error);
  }
  if (newest.value === undefined) {
    return ok({ generation: -1, state: { kind: "empty" } });
  }
  const { claim: value, generation } = newest.value;
  if (!isClaimFor({ key, slot, value })) {
    const why = "not a claim for this diff, property and slot";
    return err(ReviewAttemptErrors.unreadable({ path: claimLocation({ key, slot }), why }));
  }
  // `as`: `isClaimFor` checked every field admission and settling read.
  // oxlint-disable-next-line no-unsafe-type-assertion
  const claim = value as ReviewAttemptClaim;
  if (claim.settled !== undefined) {
    return ok({ generation, state: { claim, kind: "settled" } });
  }
  if (claim.claimantPid === null) {
    return ok({ generation, state: { claim, kind: "running" } });
  }
  const holder = identityOf(claim.claimantPid);
  const live = holder.running && !holder.zombie && holder.start === claim.claimantStart;
  return ok({ generation, state: { claim, kind: live ? "running" : "abandoned" } });
}

/**
 * Both slots of a key, read and judged.
 *
 * @param identityOf how a claimant's pid is judged now
 * @param rows the open connection's row operations
 * @returns the initial slot and the retry slot, or the first read that failed
 */
export async function readSlots({
  identityOf,
  key,
  rows,
}: {
  identityOf: IdentityOf;
  key: ReviewAttemptKey;
  rows: ReviewAttemptRows;
}): Promise<Result<{ initial: SlotReading; retry: SlotReading }, ReviewAttemptError>> {
  const initial = await readSlot({ identityOf, key, rows, slot: "initial" });
  if (initial.isErr()) {
    return err(initial.error);
  }
  const secondSlot = await readSlot({ identityOf, key, rows, slot: "incomplete-retry" });
  if (secondSlot.isErr()) {
    return err(secondSlot.error);
  }
  return ok({ initial: initial.value, retry: secondSlot.value });
}
