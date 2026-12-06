/**
 * Where the two attempts of a ledger-contracted review are claimed: one directory per diff and property under
 * `$SLOPWEAVER_HOME/orchestration/review-attempts/`, and per slot a SEQUENCE of claim files, `<slot>.<n>.json`. The
 * decision is `./reviewAttempts.ts`'s; this module is its effectful shell.
 *
 * A slot's state is its highest-numbered claim, and a claim is an EXCLUSIVE create (`wx`) of the next number. No
 * claim file is ever replaced or removed except by the attempt that holds it: a Codex pass's own process, or, for a
 * fallback, the record of the request whose prepare took the claim, a different process. That is the whole race
 * argument: two processes that read the same state compute the same next name, so exactly one create succeeds and the
 * other is refused as running — whether the state they read was empty or an abandoned claim. Replacing an abandoned
 * claim IN PLACE could not say that: a remove-then-create removes whatever is at the path, which can be a competitor's
 * live claim taken a moment earlier, and both would then run. Settling rewrites the holding attempt's file atomically;
 * releasing removes it, so the slot reads as the claim before it. Any read the register cannot parse refuses rather
 * than admitting.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isRecord } from "#lib/parsers.js";
import { type IdentityOf, processIdentityOf } from "#lib/processIdentity.js";
import { err, ok, type Result } from "#lib/result.js";
import { stableStringify } from "#lib/stableStringify.js";
import { writeFileAtomic } from "#lib/writeAtomic.js";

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
  type ReviewAttemptSlotState,
} from "./reviewAttempts.js";

/** One key's directory: named by a digest of the key, so no id can reach a path. */
function keyDirectory({ orchestrationRoot, key }: { orchestrationRoot: string; key: ReviewAttemptKey }): string {
  const digest = createHash("sha256")
    .update(stableStringify({ value: { diffSha256: key.diffSha256, propertyId: key.propertyId } }))
    .digest("hex");
  return join(orchestrationRoot, "review-attempts", digest);
}

/** One numbered claim file of a slot. */
function claimPath({ directory, slot, index }: { directory: string; slot: ReviewAttemptSlot; index: number }): string {
  return join(directory, `${slot}.${String(index)}.json`);
}

/** The highest claim number a slot holds in the directory, or -1 when it holds none. */
function highestClaimIndex({ directory, slot }: { directory: string; slot: ReviewAttemptSlot }): number {
  let names: readonly string[];
  try {
    names = readdirSync(directory);
  } catch {
    return -1;
  }
  const pattern = new RegExp(`^${slot}\\.(\\d+)\\.json$`);
  let highest = -1;
  for (const name of names) {
    const digits = pattern.exec(name)?.[1];
    if (digits !== undefined) {
      highest = Math.max(highest, Number(digits));
    }
  }
  return highest;
}

/** Whether a parsed value is a claim this register wrote for this key and slot. */
function isClaimFor({ value, key, slot }: { value: unknown; key: ReviewAttemptKey; slot: ReviewAttemptSlot }): boolean {
  if (!isRecord(value) || value["schemaVersion"] !== 1 || value["slot"] !== slot || !isRecord(value["key"])) {
    return false;
  }
  const settled = value["settled"];
  return (
    value["key"]["diffSha256"] === key.diffSha256 &&
    value["key"]["propertyId"] === key.propertyId &&
    (value["claimantPid"] === null || typeof value["claimantPid"] === "number") &&
    (value["reviewer"] === "codex" || value["reviewer"] === "claude-fallback") &&
    (settled === undefined ||
      (isRecord(settled) &&
        typeof settled["attemptId"] === "string" &&
        (settled["outcome"] === "conclusive" || settled["outcome"] === "incomplete")))
  );
}

/** One slot as admission reads it, with the path of its newest claim and of the next one. */
interface SlotReading {
  readonly state: ReviewAttemptSlotState;
  /** The newest claim's file, or undefined when the slot holds none. */
  readonly currentPath: string | undefined;
  /** Where the next claim is created, exclusively. */
  readonly nextPath: string;
}

/** One slot as admission reads it, judging a running claim by its claimant's pid and start stamp. */
function readSlot({
  directory,
  key,
  slot,
  identityOf,
}: {
  directory: string;
  key: ReviewAttemptKey;
  slot: ReviewAttemptSlot;
  identityOf: IdentityOf;
}): Result<SlotReading, ReviewAttemptError> {
  const highest = highestClaimIndex({ directory, slot });
  const nextPath = claimPath({ directory, index: highest + 1, slot });
  if (highest < 0) {
    return ok({ currentPath: undefined, nextPath, state: { kind: "empty" } });
  }
  const path = claimPath({ directory, index: highest, slot });
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    return err(ReviewAttemptErrors.unreadable({ path, why: errorMessage({ error }) }));
  }
  if (!isClaimFor({ key, slot, value })) {
    return err(ReviewAttemptErrors.unreadable({ path, why: "not a claim for this diff, property and slot" }));
  }
  // `as`: `isClaimFor` checked every field admission and settling read.
  // oxlint-disable-next-line no-unsafe-type-assertion
  const claim = value as ReviewAttemptClaim;
  if (claim.settled !== undefined) {
    return ok({ currentPath: path, nextPath, state: { claim, kind: "settled" } });
  }
  if (claim.claimantPid === null) {
    return ok({ currentPath: path, nextPath, state: { claim, kind: "running" } });
  }
  const holder = identityOf(claim.claimantPid);
  const live = holder.running && !holder.zombie && holder.start === claim.claimantStart;
  return ok({ currentPath: path, nextPath, state: { claim, kind: live ? "running" : "abandoned" } });
}

/** Both slots read, admission decided, and the exclusive path the admitted claim is created at. */
function admittedClaimPath({
  directory,
  identityOf,
  key,
  requestedRetryOf,
}: {
  directory: string;
  identityOf: IdentityOf;
  key: ReviewAttemptKey;
  requestedRetryOf: string | undefined;
}): Result<{ decision: ReviewAttemptAdmission; path: string }, ReviewAttemptError> {
  const initialSlot = readSlot({ directory, identityOf, key, slot: "initial" });
  const secondSlot = readSlot({ directory, identityOf, key, slot: "incomplete-retry" });
  return initialSlot.andThen((first) =>
    secondSlot.andThen((second) =>
      decideReviewAttemptAdmission({ initial: first.state, requestedRetryOf, retry: second.state }).map((decision) => ({
        decision,
        path: decision.slot === "initial" ? first.nextPath : second.nextPath,
      })),
    ),
  );
}

/**
 * The attempt that concluded this diff and property, read without claiming anything: the description review's
 * `review-prepare` uses it to find an earlier packet's verdict so it can be recorded. An unreadable claim is an error,
 * never "no verdict".
 *
 * @param orchestrationRoot `$SLOPWEAVER_HOME/orchestration`
 * @param key the diff and property the attempt answered
 * @param identityOf how a claimant's pid is judged now; a test passes a fixture
 * @returns the concluded attempt, undefined when the register holds no verdict, or why it cannot be read
 */
export function readConcludedReviewAttempt({
  orchestrationRoot,
  key,
  identityOf = (pid) => processIdentityOf({ pid }),
}: {
  orchestrationRoot: string;
  key: ReviewAttemptKey;
  identityOf?: IdentityOf;
}): Result<ConcludedReviewAttempt | undefined, ReviewAttemptError> {
  const directory = keyDirectory({ key, orchestrationRoot });
  return readSlot({ directory, identityOf, key, slot: "initial" }).andThen((first) =>
    readSlot({ directory, identityOf, key, slot: "incomplete-retry" }).map((second) =>
      concludedReviewAttemptOf({ initial: first.state, retry: second.state }),
    ),
  );
}

/** A held slot: settle it with what the attempt produced, or release it when it produced neither. */
export interface HeldReviewAttempt {
  readonly slot: ReviewAttemptSlot;
  readonly settle: (args: { attemptId: string; outcome: ReviewAttemptOutcome | "release"; atIso: string }) => void;
}

/**
 * Claim the next attempt over this diff and property, or say why none may run.
 *
 * @param orchestrationRoot `$SLOPWEAVER_HOME/orchestration`
 * @param key the diff and property the attempt answers
 * @param reviewer who takes the attempt
 * @param requestedRetryOf the INCOMPLETE attempt this one retries, or undefined for a first attempt
 * @param nowIso when the claim is taken
 * @param identityOf how a claimant's pid is judged now; a test passes a fixture
 * @param beforeCreate runs between the decision and the exclusive create, the window a competing claimer acts in; a
 *   test passes that competitor
 * @returns the held slot, or why no attempt is admitted
 */
export function claimReviewAttempt({
  orchestrationRoot,
  key,
  reviewer,
  requestedRetryOf,
  nowIso,
  identityOf = (pid) => processIdentityOf({ pid }),
  beforeCreate = () => {},
}: {
  orchestrationRoot: string;
  key: ReviewAttemptKey;
  reviewer: ReviewAttemptClaim["reviewer"];
  requestedRetryOf: string | undefined;
  nowIso: string;
  identityOf?: IdentityOf;
  beforeCreate?: () => void;
}): Result<HeldReviewAttempt, ReviewAttemptError> {
  const directory = keyDirectory({ key, orchestrationRoot });
  const admitted = admittedClaimPath({ directory, identityOf, key, requestedRetryOf });
  if (admitted.isErr()) {
    return err(admitted.error);
  }
  const { decision, path } = admitted.value;
  const runsHere = reviewer === "codex";
  const claim: ReviewAttemptClaim = {
    claimantPid: runsHere ? process.pid : null,
    claimantStart: runsHere ? processIdentityOf({ pid: process.pid }).start : undefined,
    claimedAtIso: nowIso,
    key,
    reviewer,
    schemaVersion: 1,
    slot: decision.slot,
  };
  beforeCreate();
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(path, `${stableStringify({ value: claim })}\n`, { flag: "wx" });
  } catch {
    return err(ReviewAttemptErrors.running({ slot: decision.slot }));
  }
  return ok({
    settle: ({ attemptId, outcome, atIso }) => {
      if (outcome === "release") {
        rmSync(path, { force: true });
        return;
      }
      writeFileAtomic({
        contents: `${stableStringify({ value: { ...claim, settled: { atIso, attemptId, outcome } } })}\n`,
        path,
      });
    },
    slot: decision.slot,
  });
}

/**
 * Settle a slot a different process claimed: the fallback claims at prepare and settles at record, two processes
 * apart. Only a pending fallback claim for the same key and slot is settled; anything else is refused. A fallback
 * claim names no pid, so it never reads as abandoned and no later claim can stack above it: the newest claim is the
 * one the prepare took. Residue, stated: a fallback request prepared and never recorded holds its slot, so that
 * packet takes no further attempt.
 *
 * @param orchestrationRoot `$SLOPWEAVER_HOME/orchestration`
 * @param key the diff and property the attempt answered
 * @param slot the slot the prepare claimed
 * @param attemptId the record's id, which a retry names
 * @param outcome what the answer was, or `release` when it produced neither
 * @param atIso when it settled
 * @returns true once settled, or why the slot cannot be
 */
export function settleClaimedReviewAttempt({
  orchestrationRoot,
  key,
  slot,
  attemptId,
  outcome,
  atIso,
}: {
  orchestrationRoot: string;
  key: ReviewAttemptKey;
  slot: ReviewAttemptSlot;
  attemptId: string;
  outcome: ReviewAttemptOutcome | "release";
  atIso: string;
}): Result<true, ReviewAttemptError> {
  const directory = keyDirectory({ key, orchestrationRoot });
  const reading = readSlot({ directory, identityOf: (pid) => processIdentityOf({ pid }), key, slot });
  if (reading.isErr()) {
    return err(reading.error);
  }
  const { currentPath, state } = reading.value;
  if (currentPath === undefined || state.kind !== "running" || state.claim.reviewer !== "claude-fallback") {
    return err(
      ReviewAttemptErrors.unreadable({
        path: directory,
        why: `the ${slot} slot holds no pending fallback claim to settle`,
      }),
    );
  }
  if (outcome === "release") {
    rmSync(currentPath, { force: true });
    return ok(true);
  }
  const settled = { ...state.claim, settled: { atIso, attemptId, outcome } };
  writeFileAtomic({ contents: `${stableStringify({ value: settled })}\n`, path: currentPath });
  return ok(true);
}
