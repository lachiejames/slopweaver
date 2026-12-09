/**
 * The SLOT LEDGER — the store's `recipe-slot-attempts` register (`./slotAttemptPort.ts`), and the effectful shell
 * around `./slotAttempt.ts`'s pure judgements.
 *
 * One row per cadence firing, keyed by a digest of `(recipeId, slotIso)` (`./slotKey.ts`), holding that firing's
 * whole story: who took it, under what lease, on which attempt, and how it ended. Every dispatcher goes through
 * {@link beginSlotAttempt} and {@link ./slotSettlement.settleSlotAttempt} — there is deliberately no second
 * door, because the failure class this closes is two dispatchers disagreeing about whether a firing happened.
 * The settle and the retirement sit in `./slotSettlement.ts`, and the seated run's admission in
 * `./slotSeatedRun.ts`; both take this module's one mutex and write through its {@link writeSlotRow}.
 *
 * ## One row per slot, never one map
 *
 * The definition-runs register is one small document, rewritten whole, and that is right for it: it is bounded by
 * the number of DEFINITIONS. A slot ledger is not — it grows with TIME. So it is one row per firing, each written
 * once and updated at most twice, and a reader only ever reads the one slot it asked about.
 *
 * ## Every change is one compare-and-set, under one mutex, never retried
 *
 * `outbound/slack/sendReservation.ts` is the measured case against a create-only primitive alone: its reservation is
 * REPLACED too, and a create-only primitive let two identical sends both claim one. A slot's row is likewise created
 * once and then REPLACED — by a settle, and by the next attempt after a failure. So every take, retake, settle,
 * start, retirement and give-back here is: take the `recipe-slot-attempts` operation lock, read the row WITH its
 * revision, make the same pure judgement as ever, and write ONE statement pinned to that revision — an
 * insert-if-absent for a firing nothing has taken, a compare-and-set for one that moved on, a compare-and-delete for
 * a give-back. A write that misses is `SLOT_REVISION_CONFLICT` and is NEVER retried: under the lock a miss means
 * another vintage of this code wrote, and refusing — nothing ran — is the only answer that cannot double a firing.
 *
 * The mutex is the whole store rather than one slot: a per-slot key would serialise the wrong thing while reading as
 * though it had serialised the right one. A busy one is waited on rather than refused — a refused BEGIN reads as
 * "something else is running this slot", which is a lie that would skip a firing.
 *
 * Lock order, stated so it can be checked rather than assumed: this mutex is taken OUTSIDE
 * `recipe-definition-runs`, never inside it. {@link ./slotSettlement.settleSlotAttempt} preserves that by stamping
 * the run BEFORE it releases, never the other way round.
 *
 * ## A store outage refuses, and the retired directory is never read
 *
 * `$SLOPWEAVER_HOME/live/recipe/slot-attempts/` was imported into the register ONCE; a store that cannot be reached
 * is `SLOT_STORE_UNAVAILABLE`, and nothing reads the old files in its place.
 */
import type { OperationLockResult } from "../../admit/operationLock.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { StoredKeyedDocument } from "../../store/keyedRegister.js";
import { holderAliveFor, type ProcessAlive } from "./holderLiveness.js";
import { judgeSlotAttempt, openSlotAttempt, type RecipeSlotAttempt, type RecipeSlotVerdict } from "./slotAttempt.js";
import { type RecipeSlotAttemptError, RecipeSlotAttemptErrors } from "./slotAttemptErrors.js";
import type { RecipeSlotAttemptPort } from "./slotAttemptPort.js";
import { acquireWaitingLock } from "./waitingLock.js";

export { slotAttemptKey, slotDeliveryKey } from "./slotKey.js";

/** The one lock key serialising every read-modify-write of the ledger, whichever slot it is about. */
const RECIPE_SLOT_ATTEMPTS_LOCK_KEY = "recipe-slot-attempts";

/** One firing's row as the store holds it: the attempt and the revision a write pins to. */
export type StoredSlotAttempt = StoredKeyedDocument<RecipeSlotAttempt>;

/**
 * Read one slot's row WITH its revision — what every locked read-judge-write here pins its write to.
 *
 * @param slotAttempts the slot ledger's port
 * @param home the state home the ledger belongs to
 * @param recipeId the row being asked about
 * @param slotIso the firing being asked about
 * @returns the stored row, `undefined` when the firing has never been attempted, or why it could not be read
 */
export async function readSlotRow({
  slotAttempts,
  home,
  recipeId,
  slotIso,
}: {
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly home: string;
  readonly recipeId: string;
  readonly slotIso: string;
}): Promise<Result<StoredSlotAttempt | undefined, RecipeSlotAttemptError>> {
  return slotAttempts.read({ home, recipeId, slotIso });
}

/**
 * Read one slot's row.
 *
 * An ABSENT row is `null` — a firing nothing has ever attempted, which is the ordinary starting state for every
 * slot. A row that is PRESENT and unreadable REFUSES, because reading a corrupt row as "never attempted" would run
 * the slot a second time, which is the exact failure this ledger exists to prevent. So does a store outage.
 *
 * @param slotAttempts the slot ledger's port
 * @param home the state home the ledger belongs to
 * @param recipeId the row being asked about
 * @param slotIso the firing being asked about
 * @returns the row, `null` when the firing has never been attempted, or why it could not be read
 */
export async function readSlotAttempt({
  slotAttempts,
  home,
  recipeId,
  slotIso,
}: {
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly home: string;
  readonly recipeId: string;
  readonly slotIso: string;
}): Promise<Result<RecipeSlotAttempt | null, RecipeSlotAttemptError>> {
  const stored = await readSlotRow({ home, recipeId, slotAttempts, slotIso });
  if (stored.isErr()) {
    return err(stored.error);
  }
  if (stored.value === undefined) {
    return ok(null);
  }
  return ok(stored.value.document);
}

/**
 * Persist one slot's row as ONE statement pinned to the revision the caller read: a create when it read none, a
 * compare-and-set otherwise. A miss is `SLOT_REVISION_CONFLICT`, never retried.
 *
 * @param slotAttempts the slot ledger's port
 * @param home the state home the ledger belongs to
 * @param attempt the row to write
 * @param read the row the caller judged, `undefined` when it found none
 * @returns the row as written, or why it was not
 */
export async function writeSlotRow({
  slotAttempts,
  home,
  attempt,
  read,
}: {
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly home: string;
  readonly attempt: RecipeSlotAttempt;
  readonly read: StoredSlotAttempt | undefined;
}): Promise<Result<RecipeSlotAttempt, RecipeSlotAttemptError>> {
  const expectedRevision = read === undefined ? null : read.revision;
  const written = await slotAttempts.compareAndSet({ attempt, expectedRevision, home });
  if (written.isErr()) {
    return err(written.error);
  }
  return ok(written.value.document);
}

/**
 * Take the ledger mutex, waiting out a busy one — a refused BEGIN would read as "something else is running
 * this slot" and skip a firing, which is the missed-run half of the failure class.
 *
 * @param home the state home the lock lives under
 * @param nowIso the instant the attempt is judged at, for the lock's own staleness check
 * @returns the held lock, or the last refusal after every attempt
 */
function acquireLedgerLock({ home, nowIso }: { home: string; nowIso: string }): OperationLockResult {
  return acquireWaitingLock({ home, key: RECIPE_SLOT_ATTEMPTS_LOCK_KEY, nowIso });
}

/**
 * Run one read-judge-write under the ledger mutex, releasing it however the body ends.
 *
 * @param home the state home the lock lives under
 * @param nowIso the reference instant
 * @param recipeId the row a busy lock's refusal names
 * @param slotIso the firing a busy lock's refusal names
 * @param body the locked work
 * @returns the body's answer, or the lock's refusal
 */
export async function underLedgerLock<Answer>({
  home,
  nowIso,
  recipeId,
  slotIso,
  body,
}: {
  readonly home: string;
  readonly nowIso: string;
  readonly recipeId: string;
  readonly slotIso: string;
  readonly body: () => Promise<Result<Answer, RecipeSlotAttemptError>>;
}): Promise<Result<Answer, RecipeSlotAttemptError>> {
  const lock = acquireLedgerLock({ home, nowIso });
  if (lock.isErr()) {
    return err(RecipeSlotAttemptErrors.notWritten({ reason: lock.error, recipeId, slotIso }));
  }
  try {
    return await body();
  } finally {
    lock.value.release();
  }
}

/** What a caller learns from trying to take one slot: the attempt it now holds, or why it may not run. */
export type SlotAttemptTake =
  | { readonly kind: "taken"; readonly attempt: RecipeSlotAttempt }
  | { readonly kind: "refused"; readonly verdict: RecipeSlotVerdict };

/** Everything a take or a retake is handed. */
interface SlotTakeRequest {
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly home: string;
  readonly recipeId: string;
  readonly slotIso: string;
  readonly holder: string;
  readonly holderPid: number | null;
  readonly holderToken: string;
  readonly leaseExpiresIso: string;
  readonly nowIso: string;
  readonly processAlive: ProcessAlive;
}

/**
 * Take one cadence firing, if this caller may have it.
 *
 * The whole read-judge-write runs inside one mutex and lands as one compare-and-set, so two dispatchers racing for
 * the same firing are serialised and the loser reads the winner's row rather than its own stale view. That is the
 * difference between this and the claim read `cli/commands/automation/runDue.ts` did for a run-here row, which was a
 * check with no set: measured, two concurrent `automation run-due` ticks both ran one `verb-run` row for the same
 * slot.
 *
 * An ABANDONED firing — an attempt whose lease expired with nothing settled — is refused here rather than
 * silently retaken, because whether retrying it is safe depends on what the effect can prove and that is
 * `./slotAttempt.ts#retryAfterUnknownIsSafe`'s judgement, not this store's. The caller reads the verdict and
 * decides.
 *
 * @param request the take: the slot ledger's port and home; the row being run and the cadence firing it covers;
 *   who is taking it (a board slug, a workspace name, a verb), the process running the effect in-process (`null`
 *   when the taker exits before the run) and the token it will quote back to settle; the row's own next firing,
 *   past which this attempt is abandoned; the reference instant; and the probe of the stored row's holder pid, so a
 *   dead in-process holder reads abandoned
 * @returns the attempt now held, the verdict that refused it, or why the ledger could not be reached
 */
export async function beginSlotAttempt(
  request: SlotTakeRequest,
): Promise<Result<SlotAttemptTake, RecipeSlotAttemptError>> {
  const { slotAttempts, home, recipeId, slotIso, nowIso, processAlive } = request;
  return underLedgerLock({
    body: async () => {
      const stored = await readSlotRow({ home, recipeId, slotAttempts, slotIso });
      if (stored.isErr()) {
        return err(stored.error);
      }
      const current = stored.value === undefined ? null : stored.value.document;
      const holderAlive = holderAliveFor({ processAlive, stored: current });
      const verdict = judgeSlotAttempt({ holderAlive, nowIso, stored: current });
      if (verdict.kind !== "open" && verdict.kind !== "retry") {
        return ok({ kind: "refused", verdict });
      }
      return takeAs({ attemptNumber: verdict.attempt, read: stored.value, request });
    },
    home,
    nowIso,
    recipeId,
    slotIso,
  });
}

/**
 * Open the attempt numbered `attemptNumber` and write it pinned to the row the caller read.
 *
 * @param request the take
 * @param attemptNumber the attempt this take opens
 * @param read the row it judged, `undefined` when none
 * @returns the attempt now held, or why it was not written
 */
async function takeAs({
  request,
  attemptNumber,
  read,
}: {
  request: SlotTakeRequest;
  attemptNumber: number;
  read: StoredSlotAttempt | undefined;
}): Promise<Result<SlotAttemptTake, RecipeSlotAttemptError>> {
  const { slotAttempts, home, recipeId, slotIso, holder, holderPid, holderToken, leaseExpiresIso, nowIso } = request;
  const attempt = openSlotAttempt({
    attempt: attemptNumber,
    holder,
    holderPid,
    holderToken,
    leaseExpiresIso,
    nowIso,
    recipeId,
    slotIso,
  });
  const written = await writeSlotRow({ attempt, home, read, slotAttempts });
  if (written.isErr()) {
    return err(written.error);
  }
  return ok({ attempt: written.value, kind: "taken" });
}

/**
 * Retake a firing whose previous attempt was ABANDONED — its lease expired with nothing settled — because
 * the caller has judged a retry safe.
 *
 * Separated from {@link beginSlotAttempt} rather than folded into it as a flag, because the judgement that
 * admits it is a real one about what the effect can prove
 * (`./slotAttempt.ts#retryAfterUnknownIsSafe`) and a boolean parameter would let a caller make it by
 * accident. The attempt count still advances, so an abandoned firing cannot be retaken without limit.
 *
 * @param request the retake, the same fields a take carries — its holder probe asks about the STORED row's holder pid,
 *   under this call's own lock
 * @returns the attempt now held, the verdict that refused it, or why the ledger could not be reached
 */
export async function retakeAbandonedSlot(
  request: SlotTakeRequest,
): Promise<Result<SlotAttemptTake, RecipeSlotAttemptError>> {
  const { slotAttempts, home, recipeId, slotIso, nowIso, processAlive } = request;
  return underLedgerLock({
    body: async () => {
      const stored = await readSlotRow({ home, recipeId, slotAttempts, slotIso });
      if (stored.isErr()) {
        return err(stored.error);
      }
      const current = stored.value === undefined ? null : stored.value.document;
      // Probed again HERE, under this lock, never carried over from the take that reported it abandoned: that
      // reading was made under a lock already released, and the row may have moved since.
      const holderAlive = holderAliveFor({ processAlive, stored: current });
      const verdict = judgeSlotAttempt({ holderAlive, nowIso, stored: current });
      if (verdict.kind !== "abandoned") {
        return ok({ kind: "refused", verdict });
      }
      return takeAs({ attemptNumber: verdict.attempt + 1, read: stored.value, request });
    },
    home,
    nowIso,
    recipeId,
    slotIso,
  });
}

/** Everything a give-back is handed. */
interface SlotGiveBackRequest {
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly home: string;
  readonly recipeId: string;
  readonly slotIso: string;
  readonly holderToken: string;
  readonly nowIso: string;
}

/**
 * Give one firing back, because the run it was taken for never happened.
 *
 * The row is REMOVED rather than settled, so the firing reads `open` again and its attempt count starts
 * over. That is right for the one thing this is for — tidy-up after a spawn or a seat that failed to start,
 * where nothing ran and no attempt was spent — and it is the reason the release is separate from a settle
 * rather than a third outcome kind: an outcome describes what a run DID, and this describes a run that did
 * not happen.
 *
 * Releasing a firing this caller does not hold is refused, exactly as settling one is. Releasing a firing
 * nobody holds is NOT: a caller cleaning up after a failed spawn cannot always know whether its lease
 * expired first, and refusing there would turn tidy-up into a branch.
 *
 * @param request the give-back: the slot ledger's port and home, the row and firing given back, the token this
 *   caller took the attempt under, and the reference instant
 * @returns nothing on success, or why the firing was not this caller's to give back
 */
export async function releaseSlotAttempt(request: SlotGiveBackRequest): Promise<Result<null, RecipeSlotAttemptError>> {
  const { slotAttempts, home, recipeId, slotIso, holderToken, nowIso } = request;
  return underLedgerLock({
    body: async () => {
      const stored = await readSlotRow({ home, recipeId, slotAttempts, slotIso });
      if (stored.isErr()) {
        return err(stored.error);
      }
      if (stored.value === undefined) {
        return ok(null);
      }
      if (stored.value.document.holderToken !== holderToken) {
        return err(RecipeSlotAttemptErrors.tokenMismatch({ holder: stored.value.document.holder, recipeId, slotIso }));
      }
      const removed = await slotAttempts.release({ expectedRevision: stored.value.revision, home, recipeId, slotIso });
      if (removed.isErr()) {
        return err(removed.error);
      }
      return ok(null);
    },
    home,
    nowIso,
    recipeId,
    slotIso,
  });
}

/**
 * Give back an attempt that has NOT STARTED — the same removal as {@link releaseSlotAttempt}, with the
 * "not started" fact re-checked under the mutex rather than trusted from an earlier read.
 *
 * The seated carry-forward (`cli/commands/automation/seatedAdmission.ts`) reads the token's open attempt off an
 * unlocked scan, sees `runStartedAtIso` null, and gives it back. Between that read and a plain release, a
 * second invocation of the same seated command can START the attempt — `startSeatedRun` stamps it under
 * this same mutex — and a release that checks only the token would then remove a row whose run is under
 * way, letting the second invocation take and start the firing again: two runs under one token, which is
 * the double the whole ledger exists to refuse. So the check and the removal are one locked act here, the removal
 * pinned to the revision that was checked, and an attempt that started in the gap is refused.
 *
 * @param request the give-back: the slot ledger's port and home, the row and firing given back, the token this
 *   caller took the attempt under, and the reference instant
 * @returns `given-back` when the row was removed (or was already gone), `started` when its run began first
 */
export async function giveBackUnstartedAttempt(
  request: SlotGiveBackRequest,
): Promise<
  Result<{ readonly kind: "given-back" } | { readonly kind: "started"; readonly at: string }, RecipeSlotAttemptError>
> {
  const { slotAttempts, home, recipeId, slotIso, holderToken, nowIso } = request;
  return underLedgerLock({
    body: async () => {
      const stored = await readSlotRow({ home, recipeId, slotAttempts, slotIso });
      if (stored.isErr()) {
        return err(stored.error);
      }
      if (stored.value === undefined) {
        return ok({ kind: "given-back" } as const);
      }
      const attempt = stored.value.document;
      if (attempt.holderToken !== holderToken) {
        return err(RecipeSlotAttemptErrors.tokenMismatch({ holder: attempt.holder, recipeId, slotIso }));
      }
      if (attempt.runStartedAtIso !== null) {
        return ok({ at: attempt.runStartedAtIso, kind: "started" } as const);
      }
      const removed = await slotAttempts.release({ expectedRevision: stored.value.revision, home, recipeId, slotIso });
      if (removed.isErr()) {
        return err(removed.error);
      }
      return ok({ kind: "given-back" } as const);
    },
    home,
    nowIso,
    recipeId,
    slotIso,
  });
}
