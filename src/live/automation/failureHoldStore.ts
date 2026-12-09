/**
 * The effectful half of a FAILURE HOLD: reading a hold's finding off the board, and writing a hold onto a
 * definition row when a firing fails. The rules are `./failureHold.ts`.
 *
 * ## Only the `hold` key is ever written
 *
 * A definition row is shared by every checkout on the machine and by the resync registrar, so this reads the row's
 * RAW document (`./definitionPort.ts`) and sets ONE key. Re-serialising a parsed {@link RecipeDefinition} would drop
 * any field this build does not know, and would write back the defaults the parse filled in (`onMissed`, `params`).
 *
 * ## One lock for every writer of a hold, and one compare-and-set under it
 *
 * {@link RECIPE_DEFINITION_HOLDS_LOCK_KEY} serialises this write against the registrar's
 * (`../resync/registrationStore.ts`), which re-reads the hold under the same lock before it writes: before,
 * the registrar planned from an earlier read and wrote the planned row whole, so a hold placed in between was
 * lost. Under the lock each write is ONE compare-and-set on the revision just read, never retried: a conflict there
 * means a writer of another vintage moved the row, and refusing is right.
 */
import { readDerivedRowState } from "../../handover/rowState.js";
import { isSafeSlug } from "../../handover/runStore.js";
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { stateHomePaths } from "../../stateHome.js";
import { withOperatorFields } from "../resync/managedRowFields.js";
import type { RecipeDefinition, RecipeHold } from "./definition.js";
import type { RecipeDefinitionPort, StoredRecipeDefinitionRow } from "./definitionPort.js";
import { type RecipeError, RecipeErrors } from "./errors.js";
import { type FailureFindingState, failureFindingState, holdStands } from "./failureHold.js";
import { readAutomationRetirements, retiredRecipeIds } from "./retirementStore.js";
import type { RetirementPort } from "./retirementPort.js";
import { acquireWaitingLock } from "./waitingLock.js";

/** The one lock key serialising every write of a definition's `hold`, whichever row it is about. */
export const RECIPE_DEFINITION_HOLDS_LOCK_KEY = "recipe-definition-holds";

/** Where the board lives — what the lifted view reads a failure hold's finding from. */
export interface RecipeBoard {
  readonly handoverDir: string;
  readonly runsDir: string;
}

/**
 * The board under one state home.
 *
 * @param home the state home
 * @returns its handovers and run-journal directories
 */
export function recipeBoardOf({ home }: { readonly home: string }): RecipeBoard {
  const paths = stateHomePaths({ home });
  return { handoverDir: paths.handovers, runsDir: paths.runs };
}

/**
 * How a refusal names one definition row: its address in the register.
 *
 * @param recipeId the row's key
 * @returns the label a refusal prints where a file path used to stand
 */
export function definitionRowLabel({ recipeId }: { readonly recipeId: string }): string {
  return `recipe-definitions/${recipeId}`;
}

/**
 * What the board says about one failure hold's finding now.
 *
 * @param board where the rows live
 * @param finding the slug the hold names
 * @returns whether the hold stands, and why
 */
function readFailureFindingState({
  board,
  finding,
}: {
  readonly board: RecipeBoard;
  readonly finding: string;
}): FailureFindingState {
  const row = readDerivedRowState({ ...board, slug: finding });
  const filedAs = row.isOk() && row.value.settlement === "filed" ? row.value.settlementWitness : undefined;
  const witness =
    filedAs !== undefined && isSafeSlug({ slug: filedAs }) ? readDerivedRowState({ ...board, slug: filedAs }) : null;
  return failureFindingState({ finding, row, witness });
}

/**
 * One definition as the LIFTED view sees it: a failure hold carries what its finding says now.
 *
 * @param definition the row as it parsed
 * @param board where the rows live
 * @returns the same row, its failure hold carrying a `findingState`; any other row unchanged
 */
export function withFindingState({
  definition,
  board,
}: {
  readonly definition: RecipeDefinition;
  readonly board: RecipeBoard;
}): RecipeDefinition {
  const { hold } = definition;
  if (hold?.finding === undefined || hold.clearedBy !== null) {
    return definition;
  }
  return { ...definition, hold: { ...hold, findingState: readFailureFindingState({ board, finding: hold.finding }) } };
}

/**
 * The one row's parsed definition, or `null` when there is none this build reads.
 *
 * @param definitions the definitions register's port
 * @param home the state home
 * @param recipeId the row asked about
 * @returns the parsed row, `null` when the register holds none or it does not parse, or the store's refusal
 */
async function parsedRow({
  definitions,
  home,
  recipeId,
}: {
  definitions: RecipeDefinitionPort;
  home: string;
  recipeId: string;
}): Promise<Result<RecipeDefinition | null, RecipeError>> {
  const row = await definitions.get({ home, recipeId });
  if (row.isErr()) {
    return err(row.error);
  }
  if (row.value === undefined || row.value.definition.isErr()) {
    return ok(null);
  }
  return ok(row.value.definition.value);
}

/**
 * Whether one row is held RIGHT NOW, read off its row and the board at the moment of a take.
 *
 * The roster a dispatcher judged was read before its run began, and a sibling dispatcher's failure may have
 * held the row since — so a take asks again rather than trusting that read. A row that is gone or does not
 * parse answers `null`: the take's own roster already parsed it, and refusing here on a read this module
 * cannot interpret would turn a transient read into a skipped firing. A store that cannot be READ is different:
 * nothing can say the row is not held, so it is held, naming the outage.
 *
 * A row RETIRED on this install is held too, and so is every row while the retirement registry will not read: a
 * dispatcher that loaded its roster before `automation retire` ran must not begin a firing after it.
 *
 * @param home the state home the definition, the board and the retirement registry live under
 * @param recipeId the row about to be taken
 * @param definitions the definitions register's port
 * @param retirements the retirement registry's port
 * @returns why the row is held, or `null` when nothing holds it
 */
export async function rowHeldNow({
  home,
  recipeId,
  definitions,
  retirements,
}: {
  readonly home: string;
  readonly recipeId: string;
  readonly definitions: RecipeDefinitionPort;
  readonly retirements: RetirementPort;
}): Promise<string | null> {
  const registry = await readAutomationRetirements({ home, retirements });
  if (registry.isErr()) {
    return `not taken — ${registry.error.message}`;
  }
  if (retiredRecipeIds({ retirements: registry.value.retirements }).has(recipeId)) {
    return `${recipeId} is retired on this install (\`slopweaver automation retire ${recipeId} --undo\` restores it)`;
  }
  const parsed = await parsedRow({ definitions, home, recipeId });
  if (parsed.isErr()) {
    return `not taken — ${parsed.error.message}`;
  }
  if (parsed.value === null) {
    return null;
  }
  const { hold } = withFindingState({ board: recipeBoardOf({ home }), definition: parsed.value });
  if (hold === undefined || !holdStands({ hold })) {
    return null;
  }
  if (hold.findingState === undefined) {
    return hold.reason;
  }
  return hold.findingState.line;
}

/**
 * Ask {@link rowHeldNow} and, only when the row is neither held nor retired, run `start` — both under the
 * definition hold lock, so the firing `start` begins cannot interleave with a hold or a retirement another PROCESS
 * writes. `automation retire` and every hold writer take this same lock: one of theirs lands wholly before the
 * ask (and refuses the start) or wholly after the firing has begun (a firing already running, which neither
 * cancels). The lock is a file lock across processes, held across the awaited ask and start alike.
 *
 * Lock order is this lock, then the slot ledger's own inside `start`; nothing takes them the other way round.
 *
 * @param home the state home both the registry and the lock live under
 * @param recipeId the row about to start a firing
 * @param nowIso the instant the lock's staleness is judged at
 * @param definitions the definitions register's port
 * @param retirements the retirement registry's port
 * @param start the ledger write that begins the firing, made with the lock held
 * @returns what `start` answered, `held` with the line naming the hold or retirement, or `busy` with why the lock
 *   could not be taken
 */
export async function startUnlessHeld<T>({
  home,
  recipeId,
  nowIso,
  definitions,
  retirements,
  start,
}: {
  readonly home: string;
  readonly recipeId: string;
  readonly nowIso: string;
  readonly definitions: RecipeDefinitionPort;
  readonly retirements: RetirementPort;
  readonly start: () => Promise<T>;
}): Promise<
  | { readonly kind: "busy"; readonly why: string }
  | { readonly kind: "held"; readonly why: string }
  | { readonly kind: "started"; readonly value: T }
> {
  const lock = acquireWaitingLock({ home, key: RECIPE_DEFINITION_HOLDS_LOCK_KEY, nowIso });
  if (lock.isErr()) {
    return { kind: "busy", why: `the definition hold lock is busy (${lock.error})` };
  }
  try {
    const heldBecause = await rowHeldNow({ definitions, home, recipeId, retirements });
    if (heldBecause !== null) {
      return { kind: "held", why: heldBecause };
    }
    return { kind: "started", value: await start() };
  } finally {
    lock.value.release();
  }
}

/**
 * When the row's LIFTED failure hold was placed, read off its row and the board at the moment of a take — the
 * instant before which every attempt belongs to a failure its fix already answered (`./strandedAttempt.ts`).
 *
 * A failure hold lifted on its finding's fix and one released by the owner's `clearedBy` both answer: either way the row
 * was let run again, and an older death re-holding it would undo that. An owner hold carries no finding and a
 * standing hold lifts nothing, so neither answers one; neither does a row that is gone or does not parse, which
 * leaves every earlier death judged as before.
 *
 * @param home the state home the definition and the board live under
 * @param recipeId the row about to be taken
 * @param definitions the definitions register's port
 * @returns the lifted failure hold's `askedIso`, `null` when the row carries none, or the store's refusal
 */
export async function liftedFailureHoldAskedIso({
  home,
  recipeId,
  definitions,
}: {
  readonly home: string;
  readonly recipeId: string;
  readonly definitions: RecipeDefinitionPort;
}): Promise<Result<string | null, RecipeError>> {
  const parsed = await parsedRow({ definitions, home, recipeId });
  if (parsed.isErr()) {
    return err(parsed.error);
  }
  if (parsed.value === null) {
    return ok(null);
  }
  const { hold } = withFindingState({ board: recipeBoardOf({ home }), definition: parsed.value });
  if (hold?.finding === undefined || holdStands({ hold })) {
    return ok(null);
  }
  return ok(hold.askedIso);
}

/** What placing a failure hold did. */
export type PlaceFailureHoldOutcome =
  | {
      /** The row is now held on the new finding — the one case that files it. */
      readonly kind: "placed";
    }
  | {
      /** A failure hold already stands; its finding is the one this failure belongs to. */
      readonly kind: "already";
      readonly finding: string;
    }
  | {
      /** The owner's own hold already stands; it outranks a failure hold, and nothing files. */
      readonly kind: "owner-held";
    };

/**
 * The row's raw JSON object and its parse, or why a hold cannot be written onto it.
 *
 * @param row the row as read, or `undefined` when the register holds none
 * @param recipeId the row's key
 * @returns the raw object, the parse and the revision, or the refusal
 */
function holdableRow({
  row,
  recipeId,
}: {
  row: StoredRecipeDefinitionRow | undefined;
  recipeId: string;
}): Result<
  { readonly raw: Record<string, unknown>; readonly parsed: RecipeDefinition; readonly revision: number },
  RecipeError
> {
  const path = definitionRowLabel({ recipeId });
  if (row === undefined) {
    return err(RecipeErrors.holdNotPlaced({ detail: "the register holds no such row", path }));
  }
  if (!isRecord(row.document)) {
    return err(RecipeErrors.holdNotPlaced({ detail: "the row is not a JSON object", path }));
  }
  if (row.definition.isErr()) {
    return err(RecipeErrors.holdNotPlaced({ detail: `it does not parse: ${row.definition.error.message}`, path }));
  }
  return ok({ parsed: row.definition.value, raw: row.document, revision: row.revision });
}

/** Decide, under the lock, what the hold write does, and make it as one compare-and-set. */
async function placeLocked({
  home,
  recipeId,
  hold,
  board,
  definitions,
}: {
  home: string;
  recipeId: string;
  hold: RecipeHold;
  board: RecipeBoard;
  definitions: RecipeDefinitionPort;
}): Promise<Result<PlaceFailureHoldOutcome, RecipeError>> {
  const read = await definitions.get({ home, recipeId });
  if (read.isErr()) {
    return err(read.error);
  }
  const row = holdableRow({ recipeId, row: read.value });
  if (row.isErr()) {
    return err(row.error);
  }
  const standing = withFindingState({ board, definition: row.value.parsed }).hold;
  if (standing !== undefined && holdStands({ hold: standing })) {
    return ok(standing.finding === undefined ? { kind: "owner-held" } : { finding: standing.finding, kind: "already" });
  }
  const written = await definitions.replace({
    document: { ...row.value.raw, hold },
    expectedRevision: row.value.revision,
    home,
    recipeId,
  });
  if (written.isErr()) {
    return err(written.error);
  }
  return ok({ kind: "placed" });
}

/**
 * Write a whole definition a verb derives, carrying forward the `enabled`, `hold`, `channelApprovals` and `names` the
 * stored row holds — none is ever the deriving verb's. Read and written under the hold lock, so a hold placed or an
 * `automation disable` landed a moment ago survives a re-register; the write is one create or one compare-and-set,
 * never retried.
 *
 * @param home the state home whose hold lock is taken
 * @param definitions the definitions register's port
 * @param definition the row the verb derives
 * @param nowIso the instant, for the lock's own staleness check
 * @returns the row as written and whether a row stood there before, or why nothing was written
 */
export async function writeDefinitionKeepingHold({
  home,
  definitions,
  definition,
  nowIso,
}: {
  readonly home: string;
  readonly definitions: RecipeDefinitionPort;
  readonly definition: RecipeDefinition;
  readonly nowIso: string;
}): Promise<Result<{ readonly written: RecipeDefinition; readonly replaced: boolean }, RecipeError>> {
  const path = definitionRowLabel({ recipeId: definition.recipeId });
  const lock = acquireWaitingLock({ home, key: RECIPE_DEFINITION_HOLDS_LOCK_KEY, nowIso });
  if (lock.isErr()) {
    return err(RecipeErrors.definitionNotWritten({ detail: `its lock is busy: ${lock.error}`, path }));
  }
  try {
    const current = await definitions.get({ home, recipeId: definition.recipeId });
    if (current.isErr()) {
      return err(current.error);
    }
    if (current.value === undefined) {
      const created = await definitions.create({ document: definition, home, recipeId: definition.recipeId });
      return created.map(() => ({ replaced: false, written: definition }));
    }
    let written: RecipeDefinition = definition;
    if (current.value.definition.isOk()) {
      written = withOperatorFields({ current: current.value.definition.value, wanted: definition });
    }
    const replaced = await definitions.replace({
      document: written,
      expectedRevision: current.value.revision,
      home,
      recipeId: definition.recipeId,
    });
    return replaced.map(() => ({ replaced: true, written }));
  } finally {
    lock.value.release();
  }
}

/**
 * Hold one row because a firing failed, naming the finding whose fix lifts it.
 *
 * A standing hold is never replaced — an owner hold outranks this one, and a standing failure hold already
 * names the finding this failure belongs to, which is how one broken row files ONE finding. A failure hold
 * whose finding says the fix landed no longer stands, so a fresh failure replaces it.
 *
 * @param home the state home the definition lives under
 * @param definitions the definitions register's port
 * @param recipeId the row that failed
 * @param finding the slug of the finding the hold names
 * @param reason the hold's reason, from `failureHoldReason`
 * @param nowIso the instant the hold is placed at
 * @returns what the write did, or why the row could not be held
 */
export async function placeFailureHold({
  home,
  definitions,
  recipeId,
  finding,
  reason,
  nowIso,
}: {
  readonly home: string;
  readonly definitions: RecipeDefinitionPort;
  readonly recipeId: string;
  readonly finding: string;
  readonly reason: string;
  readonly nowIso: string;
}): Promise<Result<PlaceFailureHoldOutcome, RecipeError>> {
  const lock = acquireWaitingLock({ home, key: RECIPE_DEFINITION_HOLDS_LOCK_KEY, nowIso });
  if (lock.isErr()) {
    return err(
      RecipeErrors.holdNotPlaced({ detail: `its lock is busy: ${lock.error}`, path: definitionRowLabel({ recipeId }) }),
    );
  }
  try {
    const hold: RecipeHold = { askedIso: nowIso, clearedBy: null, finding, reason };
    return await placeLocked({ board: recipeBoardOf({ home }), definitions, hold, home, recipeId });
  } finally {
    lock.value.release();
  }
}
