/**
 * Writing what `./registrationPlan.ts` decided into the definitions register (`../automation/definitionPort.ts`),
 * and remembering which rows this registrar wrote (`./resyncOwnedPort.ts`).
 *
 * ## The ownership record is what makes a delisting honest
 *
 * The definitions register is outside code review and nothing gates what lands there
 * (`live/automation/definitionStore.ts`'s own header says so). A registrar that delisted every managed-looking
 * id it did not currently derive would therefore delete a row somebody wrote by hand under the same
 * prefix. So a delisting is only ever taken against an id THIS registrar recorded writing, and anything else
 * wearing the prefix is reported as a conflict and left where it is.
 *
 * Ownership is recorded AFTER the definition it names is written, never before. A pass that dies between
 * the two leaves a row this registrar will treat as somebody else's — visible, and reported every pass —
 * which is the failure that asks a human a question rather than the one that deletes their row.
 *
 * ## Every write is one statement pinned to what the lock read
 *
 * Under the definition hold lock each row is read by its key, judged, and written by ONE create (insert-if-absent),
 * compare-and-set or compare-and-delete on the revision just read — never retried. A conflict there means a writer
 * of another vintage moved the row, and the row is refused rather than overwritten.
 *
 * ## The retirement registry is read again under the lock
 *
 * The plan is decided before the definition hold lock is taken, and `automation retire` takes that same lock. So
 * the registry is re-read once the lock is held, and a create or update of an id retired since the plan was read is
 * refused rather than written: either this pass sees the retirement, or it finishes before `automation retire` gets
 * the lock and that verb removes what it wrote. A delisting the plan took on a retirement an `--undo` has since taken
 * back is refused the same way, so a row wanted again is never deleted. A registry that will not read fails the whole
 * pass, since reading it as empty would write every retired row back.
 */
import { err, ok, type Result } from "../../lib/result.js";
import type { RecipeDefinitionPort } from "../automation/definitionPort.js";
import { RECIPE_DEFINITION_HOLDS_LOCK_KEY } from "../automation/failureHoldStore.js";
import type { RetirementPort } from "../automation/retirementPort.js";
import { readAutomationRetirements, retiredRecipeIds } from "../automation/retirementStore.js";
import { acquireWaitingLock } from "../automation/waitingLock.js";
import { withOperatorFields } from "./managedRowFields.js";
import type { RegistrationChange, RegistrationPlan } from "./registrationPlan.js";
import { type LockedReads, type Occupant, occupantOf, writeRefusal } from "./registrationRefusal.js";
import type { ResyncOwnedPort } from "./resyncOwnedPort.js";
import { sameDefinition } from "./sameDefinition.js";

/** One row this pass declined to touch at the moment of writing, and why. */
export interface RefusedWrite {
  readonly recipeId: string;
  readonly reason: string;
}

/** What one applied pass actually did, so a caller reports the write rather than the intention. */
export interface AppliedRegistration {
  readonly created: readonly string[];
  readonly updated: readonly string[];
  readonly delisted: readonly string[];
  /** Rows the plan asked for that the stored row, or the retirement registry, contradicted. Never written. */
  readonly refused: readonly RefusedWrite[];
}

/** The one failure a registration pass answers, whichever step stopped it. */
function unreconciled({ why }: { why: string }): Result<AppliedRegistration> {
  return err([`could not reconcile the resync definitions: ${why}`]);
}

/** What one pass accumulates while it walks the plan. */
interface PassTally {
  readonly created: string[];
  readonly updated: string[];
  readonly delisted: string[];
  readonly refused: RefusedWrite[];
  readonly nowOwned: Set<string>;
}

/**
 * Apply one plan: write every create and update, remove every delisting, and record what is now owned.
 *
 * The ownership record is read again under the lock rather than taken from the plan's earlier read: `automation
 * retire` releases an id under the same lock, so an update or a delisting the plan took on ownership since released
 * is refused, and the record this pass writes starts from what stood under the lock, never re-adding a released id.
 * An ownership record that will not read fails the whole pass and is left as it stands, since writing back from an
 * empty read would drop every id it held and turn each of those rows into somebody else's for good.
 *
 * @param plan the plan `planResyncRegistration` decided
 * @param definitions the definitions register's port
 * @param retirements the retirement registry's port, re-read under the lock
 * @param resyncOwned the ownership record's port, read under the lock and replaced from that read
 * @param home the state home whose hold lock the pass takes, so a hold placed since the plan was read survives
 * @param nowIso the instant the pass runs at, for the lock's own staleness check
 * @returns what was written, or the one reason the pass could not complete
 */
export async function applyResyncRegistration({
  plan,
  definitions,
  retirements,
  resyncOwned,
  home,
  nowIso,
}: {
  readonly plan: RegistrationPlan;
  readonly definitions: RecipeDefinitionPort;
  readonly retirements: RetirementPort;
  readonly resyncOwned: ResyncOwnedPort;
  readonly home: string;
  readonly nowIso: string;
}): Promise<Result<AppliedRegistration>> {
  const tally: PassTally = { created: [], delisted: [], nowOwned: new Set(), refused: [], updated: [] };
  const lock = acquireWaitingLock({ home, key: RECIPE_DEFINITION_HOLDS_LOCK_KEY, nowIso });
  if (lock.isErr()) {
    return unreconciled({ why: `the definition hold lock is busy: ${lock.error}` });
  }
  try {
    const registry = await readAutomationRetirements({ home, retirements });
    if (registry.isErr()) {
      return unreconciled({ why: `${registry.error.message} — nothing written` });
    }
    const retiredNow = retiredRecipeIds({ retirements: registry.value.retirements });
    const ownership = await resyncOwned.read({ home });
    if (ownership.isErr()) {
      return unreconciled({
        why: `the ownership record could not be read (${ownership.error.message}) — nothing written`,
      });
    }
    const ownedNow: ReadonlySet<string> = new Set(ownership.value.recipeIds);
    ownedNow.forEach((recipeId) => tally.nowOwned.add(recipeId));
    const locked = { ownedNow, plannedRetired: new Set(plan.retiredOnInstall), retiredNow };
    for (const change of plan.changes) {
      const applied = await applyOne({ change, definitions, home, locked, tally });
      if (applied.isErr()) {
        return unreconciled({ why: applied.error });
      }
    }
    const recorded = await resyncOwned.replace({
      expectedRevision: ownership.value.revision,
      home,
      recipeIds: [...tally.nowOwned].toSorted(),
    });
    if (recorded.isErr()) {
      return unreconciled({ why: `the ownership record was not written: ${recorded.error.message}` });
    }
  } finally {
    lock.value.release();
  }

  return ok({
    created: tally.created.toSorted(),
    delisted: tally.delisted.toSorted(),
    refused: tally.refused.toSorted((left, right) => left.recipeId.localeCompare(right.recipeId)),
    updated: tally.updated.toSorted(),
  });
}

/**
 * Record ownership of an unchanged row only when the row at ITS OWN key is that row, read under the lock.
 *
 * An id the locked ownership record already names stays as it is. Any other is adopted only when the plan found it
 * identical to what this build derives AND the row under the lock still reads exactly as the plan read it, so an id
 * `automation retire` released, or a row edited since the plan, is never claimed.
 *
 * @param change the unchanged verdict, carrying the row as the plan read it when it is an adoption
 * @param occupant what stands at the row's key under the lock
 * @param ownedNow the ids the ownership record named under the lock
 * @param tally where a refusal is reported and an adoption recorded
 */
function keepUnchanged({
  change,
  occupant,
  ownedNow,
  tally,
}: {
  readonly change: RegistrationChange;
  readonly occupant: Occupant;
  readonly ownedNow: ReadonlySet<string>;
  readonly tally: PassTally;
}): void {
  const { recipeId } = change;
  if (occupant.kind !== "row" || occupant.recipeId !== recipeId) {
    tally.refused.push({
      reason:
        "the plan matched a row by its recipeId, but the row at this id's own key is not that row — ownership not recorded",
      recipeId,
    });
    return;
  }
  if (ownedNow.has(recipeId)) {
    return;
  }
  if (change.definition === null) {
    tally.refused.push({
      reason: "no longer recorded as this registrar's since this pass was planned, so it was left as it is",
      recipeId,
    });
    return;
  }
  if (sameDefinition({ left: occupant.definition, right: change.definition })) {
    tally.nowOwned.add(recipeId);
    return;
  }
  tally.refused.push({
    reason: "changed since the plan found it identical to the derived row, so ownership was not recorded",
    recipeId,
  });
}

/**
 * One change's store effect: one create, compare-and-set or compare-and-delete, or a refusal recorded in the tally.
 *
 * @returns nothing once the change is applied or refused, or why the store could not be reached
 */
async function applyOne({
  change,
  definitions,
  home,
  locked,
  tally,
}: {
  readonly change: RegistrationChange;
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly locked: LockedReads;
  readonly tally: PassTally;
}): Promise<Result<void, string>> {
  if (change.action === "conflict") {
    return ok(undefined);
  }
  const read = await definitions.get({ home, recipeId: change.recipeId });
  if (read.isErr()) {
    return err(read.error.message);
  }
  const occupant = occupantOf({ row: read.value });
  if (change.action === "unchanged") {
    keepUnchanged({ change, occupant, ownedNow: locked.ownedNow, tally });
    return ok(undefined);
  }
  const reason = writeRefusal({ change, locked, occupant });
  if (reason !== null) {
    tally.refused.push({ reason, recipeId: change.recipeId });
    return ok(undefined);
  }
  const written = await writeChange({ change, definitions, home, occupant });
  if (written.isErr()) {
    if (written.error.refused === undefined) {
      return err(written.error.why);
    }
    tally.refused.push({ reason: written.error.refused, recipeId: change.recipeId });
    return ok(undefined);
  }
  if (change.action === "delist") {
    tally.nowOwned.delete(change.recipeId);
    tally.delisted.push(change.recipeId);
    return ok(undefined);
  }
  tally.nowOwned.add(change.recipeId);
  (change.action === "create" ? tally.created : tally.updated).push(change.recipeId);
  return ok(undefined);
}

/**
 * Make one admitted change's single statement.
 *
 * @returns nothing once written; `refused` when the store moved under it (a row that appeared, or one changed since
 *   the lock's read); `why` when the store could not be reached at all
 */
async function writeChange({
  change,
  definitions,
  home,
  occupant,
}: {
  readonly change: RegistrationChange;
  readonly definitions: RecipeDefinitionPort;
  readonly home: string;
  readonly occupant: Occupant;
}): Promise<Result<void, { readonly why: string; readonly refused?: string }>> {
  const { recipeId } = change;
  if (change.action === "delist") {
    if (occupant.kind === "absent") {
      return ok(undefined);
    }
    const removed = await definitions.remove({ expectedRevision: occupant.revision, home, recipeId });
    return removed.mapErr((error) =>
      movedOr({ error, refused: "the row moved under this delisting, so it was left as it is" }),
    );
  }
  // Safe: the plan attaches a definition to exactly create and update.
  const definition = change.definition!;
  if (change.action === "create") {
    const created = await definitions.create({ document: definition, home, recipeId });
    return created
      .map(() => undefined)
      .mapErr((error) =>
        movedOr({
          error,
          refused: "a row appeared at this key between the check and the write, so it was not overwritten",
        }),
      );
  }
  if (occupant.kind !== "row") {
    return ok(undefined);
  }
  // The plan was read before the lock was taken, so a hold placed or an `automation enable`/`disable` landed since
  // then is only in the stored row. Read under the lock, every operator field is carried forward whatever the plan saw.
  const replaced = await definitions.replace({
    document: withOperatorFields({ current: occupant.definition, wanted: definition }),
    expectedRevision: occupant.revision,
    home,
    recipeId,
  });
  return replaced
    .map(() => undefined)
    .mapErr((error) =>
      movedOr({ error, refused: "the row moved since this pass read it under the lock, so it was left as it is" }),
    );
}

/** A conflict or a taken key is a refusal of that row; anything else stops the pass. */
function movedOr({ error, refused }: { error: { readonly code: string; readonly message: string }; refused: string }): {
  readonly why: string;
  readonly refused?: string;
} {
  if (error.code === "RECIPE_DEFINITION_REVISION_CONFLICT" || error.code === "RECIPE_DEFINITION_ALREADY_EXISTS") {
    return { refused, why: error.message };
  }
  return { why: error.message };
}
