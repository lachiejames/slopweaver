/**
 * Reading and appending the hand-step register — the decisions over {@link ./row.js}, run through the register's
 * one door (`./registerPort.ts`).
 *
 * The register lives in the store, one row per line, postings and settlings interleaved in the order they happened
 * (`../store/schema/handSteps.ts`). The old `hand-steps/steps.jsonl` is imported once and never written again.
 *
 * ## The read REFUSES rather than reporting empty
 *
 * Same call as `../autonomy/importRegister.ts`, and here it matters for the same reason: this register's readers are a
 * floating note and a push notification, and a machine that answered "nothing is waiting on you" because a
 * read failed would be silent exactly where AGENTS.md rule 6 says silence is the expensive failure. A store that
 * cannot be reached is `REGISTER_STORE_UNAVAILABLE`, never an empty register and never a file read.
 *
 * ## A bad LINE is reported; only a failed READ refuses
 *
 * Those two are different objects and the rule above is about the read. One unparseable line used to refuse
 * the whole read: `hand done` once wrote a `did` past the cap its reader enforced, and
 * from then on `slopweaver hand list` answered nothing but `line 6 of the hand-step register is not a
 * complete row` while two steps sat open and waiting on the owner. The verb reports the bad row rather than
 * refusing the whole list.
 *
 * So a line that will not parse is SKIPPED and CARRIED OUT of the read in {@link HandRegisterRead}'s
 * `unparsed`, and **every caller prints it**. That is the load-bearing half: a dropped POSTED line is a step
 * waiting on the owner that no surface mentions, which is the same silence the paragraph above refuses, arriving
 * by a quieter road. The read cannot enforce it — the callers can only be made to face it, which is why
 * `readOpenHandSteps` hands back a record instead of a list.
 *
 * ## An append decides under the register's write lock
 *
 * Read-check-append rather than one insert: a duplicate id has to be judged against what the register already
 * holds, and several fleet sessions can hit a hand step at once. {@link HandRegisterPort.commit} runs the check
 * against the register as its transaction-scoped lock holds it and inserts in the same transaction.
 */
import { slopweaverHome } from "../homeDir.js";
import { err, ok, type Result } from "../lib/result.js";
import { safeJsonStringify } from "../lib/safeJson.js";

import { type HandStepError, HandStepErrors } from "./errors.js";
import type { RetiredHandLine } from "./lineRetirementSidecar.js";
import { type PlanEmail, readPlanEmails } from "./planSignIn.js";
import { postingOrRowRefusal } from "./postingChecks.js";
import type { HandRegisterPort, HandRegisterWrite, HandShotWrite } from "./registerPort.js";
import { conflictingField, type HandRow, isSettledRow, openHandSteps, parseHandLine } from "./row.js";
import type { HandStep } from "./step.js";
import { handRowsReadOf, type StoredHandRegister } from "./storedRegister.js";

/** What an append did. */
export interface HandAppendReceipt {
  readonly id: string;
  /** False when the register already held this exact row, which makes a retry idempotent. */
  readonly appended: boolean;
  /**
   * One entry per line the duplicate check could not read.
   *
   * Carried on a WRITE receipt because a skipped posted line is a step this append could not see: a
   * settling whose own posting is on an unparseable line reads as `unknownStep`, and a caller told only
   * that would go looking for the wrong thing.
   */
  readonly unparsed: readonly HandStepError[];
}

/** One read of the register: its rows, the lines that were not rows, and those of them retired. */
export interface HandRowsRead {
  readonly rows: readonly HandRow[];
  /** Every skipped line no retirement holds over. ALWAYS report these; never swallow them. */
  readonly unparsed: readonly HandStepError[];
  /** Skipped lines a retirement holds over — not a gap, because a later readable line settled each one's step. */
  readonly retired: readonly RetiredHandLine[];
}

/**
 * Every row the register holds, in the order they were written, plus the lines that were not rows.
 *
 * A skipped line is still parsed strictly and still skipped. Only when a recorded retirement still matches it — its
 * line number and the sha256 of its text, and the same of the later line that settled its step — is it carried in
 * `retired` instead of `unparsed`, so a caller stops reporting a gap that is proven closed (`./lineRetirement.ts`).
 *
 * @param home the state home whose store is read
 * @param register the register's door
 * @returns the rows, the unparseable lines and the retired ones, or the failure the read itself raised
 */
export async function readHandRegister({
  home,
  register,
}: {
  home: string;
  register: HandRegisterPort;
}): Promise<Result<HandRowsRead, HandStepError>> {
  return (await register.read({ home })).map((stored) => handRowsReadOf({ stored }));
}

/**
 * What one read of the register found.
 *
 * A record rather than a bare list so that `unparsed` is impossible to ignore at a call site: every caller
 * has to name the field it wants, and the one it did not name is the one that would have gone silent. See
 * this module's overview for the incident that makes that the point rather than a nicety.
 */
export interface HandRegisterRead {
  /** Every step still waiting on the owner, oldest first. */
  readonly steps: readonly HandStep[];
  /** Every id a posting row carries, open or settled, off the SAME read — what a monitor pass hands its append guard. */
  readonly postedIds: readonly string[];
  /** One entry per line the reader could not make a row of. ALWAYS report these; never swallow them. */
  readonly unparsed: readonly HandStepError[];
}

/**
 * The open steps, posted ids and unparseable lines of one read. Pure.
 *
 * @param read one read of the register
 * @returns what {@link readOpenHandSteps} answers
 */
export function openStepsOf({ read }: { read: HandRowsRead }): HandRegisterRead {
  const { rows, unparsed } = read;
  return { postedIds: postedIdsOf({ rows }), steps: openHandSteps({ rows }), unparsed };
}

/**
 * Every step still waiting on the owner, oldest first, and every line that could not be read as a row.
 *
 * An install with nothing outstanding is empty. A store the reader cannot reach still REFUSES.
 *
 * @param home the state home (defaults to the resolved home)
 * @param register the register's door
 * @returns the open steps and the unparseable lines, or the failure
 */
export async function readOpenHandSteps({
  home = slopweaverHome(),
  register,
}: {
  home?: string;
  register: HandRegisterPort;
}): Promise<Result<HandRegisterRead, HandStepError>> {
  return (await readHandRegister({ home, register })).map((read) => openStepsOf({ read }));
}

/** Every id a posting row carries, open or settled, in register order. */
function postedIdsOf({ rows }: { rows: readonly HandRow[] }): readonly string[] {
  return rows.flatMap((row) => (isSettledRow(row) ? [] : [row.step.id]));
}

/**
 * The exact bytes one row becomes, serialised from an object that inherits nothing.
 *
 * Detaching the prototype first is a measured finding the autonomy register's file writer made, kept here for the
 * same reason: `JSON.stringify` reaches a `toJSON` through the prototype chain, so a plain copy can still be rewritten on
 * its way to the register by something installed elsewhere in the process.
 *
 * @param row the row to serialise
 * @returns the one JSON line to append
 */
export function serialised({ row }: { row: HandRow }): string {
  const detached = { ...row };
  Object.setPrototypeOf(detached, null);
  return safeJsonStringify({ label: "a hand-step register row", value: detached });
}

/**
 * Whether the register already holds this exact row, which makes appending it an idempotent no-op.
 *
 * EVERY posting under the id is compared, not the first: a stale-lock takeover of the old file register could leave
 * two, and the last is the one `openHandSteps` holds open, so matching an earlier one alone is not holding the
 * offered step.
 *
 * @param rows what the register held when the lock was taken
 * @param row the row about to be written
 * @returns true when it is already there, or the conflict two disagreeing postings make
 */
export function alreadyHeld({ rows, row }: { rows: readonly HandRow[]; row: HandRow }): Result<boolean, HandStepError> {
  if (isSettledRow(row)) {
    return ok(rows.some((held) => isSettledRow(held) && held.id === row.id));
  }
  let held = false;
  for (const prior of rows) {
    if (isSettledRow(prior) || prior.step.id !== row.step.id) {
      continue;
    }
    const field = conflictingField({ first: prior.step, second: row.step });
    if (field !== undefined) {
      return err(HandStepErrors.stepIdConflict({ field, id: row.step.id }));
    }
    held = true;
  }
  return ok(held);
}

/**
 * Whether a board row may be named by a NEW card, asked under the register lock: `undefined` when it may, else why
 * not. `hand post` supplies one that reads the home board; a writer supplying none admits every row.
 */
export type RowAdmission = (query: { row: string }) => string | undefined;

/**
 * The admission a write that opens a new row-backed card meets — and only such a write: an exact retry, or the
 * settling a cut-short re-cut still owes, opens no new card, so a row gone missing or finished since the first
 * attempt must not refuse the retry that cleans up after it.
 *
 * @param admitRow the admission the caller supplied, when it supplied one
 * @param step the posting about to open a card
 * @returns nothing when the card may open, or the refusal naming its row
 */
export function rowAdmissionRefusal({
  admitRow,
  step,
}: {
  admitRow: RowAdmission | undefined;
  step: HandStep;
}): Result<void, HandStepError> {
  if (admitRow === undefined || step.row === undefined) {
    return ok(undefined);
  }
  const why = admitRow({ row: step.row });
  return why === undefined ? ok(undefined) : err(HandStepErrors.rowNotNameable({ row: step.row, why }));
}

/**
 * Whether a posting may go up beside every posting the register holds NOW, open or settled, asked under the register
 * lock: `undefined` when it may, else why not. A monitor pass supplies one so a card a racing pass recorded after its
 * own read is never doubled, even once that card is settled (`../monitor/passPost.ts`); a writer supplying none admits
 * every posting.
 */
export type PostingAdmission = (query: { posted: readonly string[] }) => string | undefined;

/** The id a row is written under, whichever kind it is. */
function rowId({ row }: { row: HandRow }): string {
  return isSettledRow(row) ? row.id : row.step.id;
}

/**
 * Append one row — a posting or a settling — under the register's write lock.
 *
 * @param row the row to write
 * @param home the state home (defaults to the resolved home)
 * @param register the register's door
 * @param admitRow what a posting opening a new row-backed card must pass, judged under the lock
 * @param admitPosting what a new posting must pass against every posting at the append, judged under the lock
 * @param authoredSignInText the fixed fragments a monitor wrote into the posting's sign-in sentences, so an ordinary
 *   word of its own template is never read as a registered plan's alias (`./planSignIn.ts`); never persisted, and
 *   absent for a posting whose every word is its author's
 * @param shot the picture a posting names, recorded in the same transaction only when the posting is newly appended
 * @returns what was written, or the failure
 */
export async function appendHandRow({
  row,
  home = slopweaverHome(),
  register,
  admitRow,
  admitPosting,
  authoredSignInText = [],
  shot,
}: {
  row: HandRow;
  home?: string;
  register: HandRegisterPort;
  admitRow?: RowAdmission | undefined;
  admitPosting?: PostingAdmission | undefined;
  authoredSignInText?: readonly string[];
  shot?: HandShotWrite | undefined;
}): Promise<Result<HandAppendReceipt, HandStepError>> {
  let plans: readonly PlanEmail[] = [];
  if (!isSettledRow(row)) {
    plans = await readPlanEmails({ home });
  }
  return register.commit({
    decide: (stored) => decideAppend({ admitPosting, admitRow, authoredSignInText, plans, row, shot, stored }),
    home,
  });
}

/**
 * The pictures a newly appended posting records beside its line: none without one, or exactly the picture the step
 * names — a picture whose digest the step does not carry is refused rather than recorded under a posting that
 * would never draw it.
 *
 * @param step the posting's step, as read back
 * @param shot the picture offered with it
 * @returns the pictures to insert, or the refusal
 */
export function postingShots({
  step,
  shot,
}: {
  step: HandStep;
  shot: HandShotWrite | undefined;
}): Result<readonly HandShotWrite[], HandStepError> {
  if (shot === undefined) {
    return ok([]);
  }
  if (step.shot?.sha256 !== shot.sha256) {
    return err(
      HandStepErrors.unwritableRow({ why: `the picture ${shot.sha256} offered is not the one the step names` }),
    );
  }
  return ok([shot]);
}

/**
 * The decision: read what is there, refuse a conflict, skip a duplicate, append otherwise. Pure.
 *
 * A settling of an id nothing open carries is refused HERE rather than at the CLI edge, so a caller that is
 * not the CLI cannot tick a step that was never posted.
 *
 * @param admitRow what a posting opening a new row-backed card must pass
 * @param admitPosting what a new posting must pass against every posting now
 * @param authoredSignInText the fixed fragments a monitor wrote into the posting's sign-in sentences
 * @param plans every registered plan's alias and cached address, read before the lock
 * @param row the row to write
 * @param shot the picture a posting names, recorded only beside a posting this decision appends
 * @param stored the register as the lock holds it
 * @returns what to insert and the receipt, or the failure
 */
function decideAppend({
  admitPosting,
  admitRow,
  authoredSignInText,
  plans,
  row: offered,
  shot,
  stored,
}: {
  admitPosting: PostingAdmission | undefined;
  admitRow: RowAdmission | undefined;
  authoredSignInText: readonly string[];
  plans: readonly PlanEmail[];
  row: HandRow;
  shot: HandShotWrite | undefined;
  stored: StoredHandRegister;
}): Result<HandRegisterWrite<HandAppendReceipt>, HandStepError> {
  // Serialised ONCE, and every check below runs on that line as the register will read it back — never on the
  // object offered. A nested `toJSON` can make the two differ, and a check of the object would then pass a
  // line the register records unchecked. The same bytes are the ones appended.
  const line = serialised({ row: offered });
  const readBack = readBackOf({ line });
  if (readBack.isErr()) {
    return err(readBack.error);
  }
  const row = readBack.value;
  const { rows, unparsed } = handRowsReadOf({ stored });
  const id = rowId({ row });
  if (isSettledRow(row) && !openHandSteps({ rows }).some((step) => step.id === id)) {
    return err(HandStepErrors.unknownStep({ id }));
  }
  const duplicate = alreadyHeld({ row, rows });
  if (duplicate.isErr()) {
    return err(duplicate.error);
  }
  if (duplicate.value) {
    // A posting already held recorded its picture in the transaction that appended it.
    return ok({ answer: { appended: false, id, unparsed }, lines: [], retirements: [], shots: [] });
  }
  if (isSettledRow(row)) {
    return ok({ answer: { appended: true, id, unparsed }, lines: [line], retirements: [], shots: [] });
  }
  // The posting form, here and not only at the two known writers: a caller of this function that is not
  // `hand post` is exactly how context-free cards reached the owner's queue (`./posting.ts`). After the duplicate
  // check, so re-posting a row already recorded stays the no-op it was.
  const shots = postingOrRowRefusal({ authoredSignInText, plans, rows, step: row.step, unparsed })
    .andThen(() => rowAdmissionRefusal({ admitRow, step: row.step }))
    .andThen(() => postingAdmissionRefusal({ admitPosting, id, rows }))
    .andThen(() => postingShots({ shot, step: row.step }));
  if (shots.isErr()) {
    return err(shots.error);
  }
  return ok({ answer: { appended: true, id, unparsed }, lines: [line], retirements: [], shots: shots.value });
}

/** The writer's {@link PostingAdmission}, asked against every posting in what the lock-held read found. */
function postingAdmissionRefusal({
  admitPosting,
  id,
  rows,
}: {
  admitPosting: PostingAdmission | undefined;
  id: string;
  rows: readonly HandRow[];
}): Result<void, HandStepError> {
  const why = admitPosting?.({ posted: postedIdsOf({ rows }) });
  return why === undefined ? ok(undefined) : err(HandStepErrors.postingNotAdmitted({ id, why }));
}

/**
 * The exact bytes about to be appended, read back as this register's own reader reads them — or its refusal.
 *
 * The last gate, and it is the READER rather than a second copy of its rules: a writer and a reader that
 * merely agree today are a pair that can drift, and once they had — `hand done` wrote a `did`
 * past a cap `../hand/row.ts` enforced on read, into an append-only file, and every read after it refused.
 * Round-tripping the serialised line through `parseHandLine` makes the two literally the same rule, so no
 * caller of this function — CLI or not — can write a line the register cannot read back.
 *
 * @param line the serialised row about to be appended
 * @returns the row the register will read, or the reader's own refusal
 */
export function readBackOf({ line }: { line: string }): Result<HandRow, HandStepError> {
  return parseHandLine({ line, lineNumber: 0 }).mapErr((error) => HandStepErrors.unwritableRow({ why: error.message }));
}
