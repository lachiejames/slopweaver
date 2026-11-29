/**
 * Writing what `./registrationPlan.ts` decided into the definition store, and remembering which rows this
 * registrar wrote.
 *
 * ## The ownership file is what makes a delisting honest
 *
 * The definition directory is outside code review and nothing gates what lands there
 * (`live/automation/definitionStore.ts`'s own header says so). A registrar that delisted every managed-looking
 * id it did not currently derive would therefore delete a row somebody wrote by hand under the same
 * prefix. So a delisting is only ever taken against an id THIS registrar recorded writing, and anything else
 * wearing the prefix is reported as a conflict and left where it is.
 *
 * Ownership is recorded AFTER the definition it names is written, never before. A pass that dies between
 * the two leaves a row this registrar will treat as somebody else's — visible, and reported every pass —
 * which is the failure that asks a human a question rather than the one that deletes their file.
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
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "../../lib/errorMessage.js";
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { safeJsonParse, safeJsonStringify } from "../../lib/safeJson.js";
import { writeFileAtomic } from "../../lib/writeAtomic.js";
import { parseRecipeDefinition, type RecipeDefinition } from "../automation/definition.js";
import { RECIPE_DEFINITION_HOLDS_LOCK_KEY } from "../automation/failureHoldStore.js";
import { readAutomationRetirements, retiredRecipeIds } from "../automation/retirementStore.js";
import { acquireWaitingLock } from "../automation/waitingLock.js";
import { withOperatorFields } from "./managedRowFields.js";
import { readOwnershipRecord, writeOwnedResyncIds } from "./ownershipRecord.js";
import { type RegistrationChange, type RegistrationPlan, sameDefinition } from "./registrationPlan.js";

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
  /** Rows the plan asked for that the file on disk, or the retirement registry, contradicted. Never written. */
  readonly refused: readonly RefusedWrite[];
}

/** The one failure a registration pass answers, whichever step stopped it. */
function unreconciled({ why }: { why: string }): Result<AppliedRegistration> {
  return err([`could not reconcile the resync definitions: ${why}`]);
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
 * @param definitionsDir the definition store, from `stateHome.ts`'s `live.recipe.definitionsDir`
 * @param ownedPath the ownership file, read under the lock and rewritten from that read
 * @param home the state home whose hold lock the pass takes, so a hold placed since the plan was read survives
 * @param nowIso the instant the pass runs at, for the lock's own staleness check
 * @returns what was written, or the one reason the pass could not complete
 */
export function applyResyncRegistration({
  plan,
  definitionsDir,
  ownedPath,
  home,
  nowIso,
}: {
  readonly plan: RegistrationPlan;
  readonly definitionsDir: string;
  readonly ownedPath: string;
  readonly home: string;
  readonly nowIso: string;
}): Result<AppliedRegistration> {
  const created: string[] = [];
  const updated: string[] = [];
  const delisted: string[] = [];
  const refused: RefusedWrite[] = [];

  const lock = acquireWaitingLock({ home, key: RECIPE_DEFINITION_HOLDS_LOCK_KEY, nowIso });
  if (lock.isErr()) {
    return unreconciled({ why: `the definition hold lock is busy: ${lock.error}` });
  }
  try {
    const retirements = readAutomationRetirements({ home });
    if (retirements.isErr()) {
      return unreconciled({ why: `${retirements.error.message} — nothing written` });
    }
    const retiredNow = retiredRecipeIds({ retirements: retirements.value.retirements });
    const ownership = readOwnershipRecord({ ownedPath });
    if (ownership.kind === "unreadable") {
      return unreconciled({
        why: `the ownership record at ${ownedPath} could not be read (${ownership.why}) — nothing written`,
      });
    }
    const ownedNow: ReadonlySet<string> = new Set(ownership.kind === "read" ? ownership.recipeIds : []);
    const nowOwned = new Set(ownedNow);
    mkdirSync(definitionsDir, { recursive: true });
    const plannedRetired = new Set(plan.retiredOnInstall);
    const locked = { ownedNow, plannedRetired, retiredNow };
    for (const change of plan.changes) {
      applyOne({ change, created, definitionsDir, delisted, locked, nowOwned, refused, updated });
    }
    writeOwnedResyncIds({ ownedPath, recipeIds: nowOwned });
  } catch (cause) {
    return unreconciled({ why: errorMessage({ error: cause }) });
  } finally {
    lock.value.release();
  }

  return ok({
    created: created.toSorted(),
    delisted: delisted.toSorted(),
    refused: refused.toSorted((left, right) => left.recipeId.localeCompare(right.recipeId)),
    updated: updated.toSorted(),
  });
}

/**
 * What physically stands at one row's path, read at the moment of writing.
 *
 * ## Why the writer checks, not only the planner
 *
 * Three separate failures each showed a different way the PLANNER's view of the directory could be
 * wrong while the writer trusted it: a file the parser rejected, a valid file whose embedded recipeId did
 * not match its filename, and a directory that could be written and searched but not LISTED. Each time the
 * create path overwrote the operator's file and recorded this registrar as its owner. Patching the planner
 * per variant is how a fourth gets found, so the writer now reads the one path it is about to touch — by
 * its known name, which works even in a directory that cannot be listed — and acts only on what is there.
 */
type Occupant =
  | { readonly kind: "absent" }
  | { readonly kind: "row"; readonly recipeId: string; readonly definition: RecipeDefinition }
  | { readonly kind: "unreadable" };

/** The occupant of one path. Any read failure other than "not there" is unreadable, never absent. */
function occupantAt({ path }: { readonly path: string }): Occupant {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    // Only a definite ENOENT means nothing is there. A permission or I/O error means SOMETHING may be, and
    // reading that as absent is the exact move that let a create overwrite a file it could not see.
    return isRecord(cause) && cause["code"] === "ENOENT" ? { kind: "absent" } : { kind: "unreadable" };
  }
  let decoded: unknown;
  try {
    decoded = safeJsonParse({ label: `recipe definition ${path}`, text });
  } catch {
    return { kind: "unreadable" };
  }
  const parsed = parseRecipeDefinition({ value: decoded });
  return parsed.isOk()
    ? { definition: parsed.value, kind: "row", recipeId: parsed.value.recipeId }
    : { kind: "unreadable" };
}

/** What the pass read under the lock, every part newer than whatever the plan was decided against. */
type LockedReads = {
  /** The ids the ownership record names under the lock, so ownership `automation retire` released since is known. */
  readonly ownedNow: ReadonlySet<string>;
  /** The targets the plan withheld as retired, so a delisting it took on a retirement since undone is known. */
  readonly plannedRetired: ReadonlySet<string>;
  /** The ids the registry retires under the lock. */
  readonly retiredNow: ReadonlySet<string>;
};

/** Why a planned write contradicts the retirement or ownership record read under the lock, or `null` when neither does. */
function lockedRefusal({
  change,
  locked,
}: {
  readonly change: RegistrationChange;
  readonly locked: LockedReads;
}): string | null {
  const { ownedNow, plannedRetired, retiredNow } = locked;
  const writes = change.action === "create" || change.action === "update";
  if (writes && retiredNow.has(change.recipeId)) {
    return "retired on this install since this pass was planned, so it was not written";
  }
  const unretiredSincePlan = plannedRetired.has(change.recipeId) && !retiredNow.has(change.recipeId);
  if (change.action === "delist" && unretiredSincePlan) {
    return "no longer retired on this install since this pass was planned, so it was left standing";
  }
  const touchesOwnedFile = change.action === "update" || change.action === "delist";
  if (touchesOwnedFile && !ownedNow.has(change.recipeId)) {
    return "no longer recorded as this registrar's since this pass was planned, so it was left as it is";
  }
  return null;
}

/** Why a planned write contradicts what is on disk or in the records read under the lock, or `null` when it may proceed. */
function writeRefusal({
  change,
  occupant,
  locked,
}: {
  readonly change: RegistrationChange;
  readonly occupant: Occupant;
  readonly locked: LockedReads;
}): string | null {
  const fromRecords = lockedRefusal({ change, locked });
  if (fromRecords !== null) {
    return fromRecords;
  }
  if (change.action === "create") {
    return occupant.kind === "absent"
      ? null
      : "the plan saw no file here and one stands at this path, so it is not this registrar's to create over";
  }
  if (change.action === "delist" && occupant.kind === "absent") {
    return null;
  }
  if (occupant.kind === "row" && occupant.recipeId === change.recipeId) {
    return null;
  }
  return occupant.kind === "row"
    ? `the file at this path holds recipe \`${occupant.recipeId}\`, not \`${change.recipeId}\` — left as it is`
    : "the file at this path could not be read as a definition, so what it holds is unknown — left as it is";
}

/**
 * Record ownership of an unchanged row only when the file at ITS OWN path is that row, read under the lock.
 *
 * The plan indexes rows by the recipeId inside a file, so an exact copy in
 * `zz-copy.json` read as "unchanged" while the canonical path held somebody else's JSON — and ownership of
 * that path was recorded without ever reading it. An id the locked ownership record already names stays as it is.
 * Any other is adopted only when the plan found it identical to what this build derives AND the file under the
 * lock still reads exactly as the plan read it, so an id `automation retire` released, or a row edited since the
 * plan, is never claimed.
 *
 * @param change the unchanged verdict, carrying the row as the plan read it when it is an adoption
 * @param ownedNow the ids the ownership record named under the lock
 * @param refused where a row whose own path is not that row is reported
 * @param nowOwned the ownership set this pass will write
 */
function keepUnchanged({
  change,
  definitionsDir,
  ownedNow,
  refused,
  nowOwned,
}: {
  readonly change: RegistrationChange;
  readonly definitionsDir: string;
  readonly ownedNow: ReadonlySet<string>;
  readonly refused: RefusedWrite[];
  readonly nowOwned: Set<string>;
}): void {
  const { recipeId } = change;
  const occupant = occupantAt({ path: definitionPath({ definitionsDir, recipeId }) });
  if (occupant.kind !== "row" || occupant.recipeId !== recipeId) {
    refused.push({
      reason:
        "the plan matched a row by its embedded recipeId, but the file at this id's own path is not that row — ownership not recorded",
      recipeId,
    });
    return;
  }
  if (ownedNow.has(recipeId)) {
    return;
  }
  if (change.definition === null) {
    refused.push({
      reason: "no longer recorded as this registrar's since this pass was planned, so it was left as it is",
      recipeId,
    });
    return;
  }
  if (sameDefinition({ left: occupant.definition, right: change.definition })) {
    nowOwned.add(recipeId);
    return;
  }
  refused.push({
    reason: "changed since the plan found it identical to the derived row, so ownership was not recorded",
    recipeId,
  });
}

/** One change's file effect. Throws on a filesystem failure, which the caller turns into a refusal. */
function applyOne({
  change,
  definitionsDir,
  created,
  updated,
  delisted,
  refused,
  nowOwned,
  locked,
}: {
  readonly change: RegistrationChange;
  readonly definitionsDir: string;
  readonly created: string[];
  readonly updated: string[];
  readonly delisted: string[];
  readonly refused: RefusedWrite[];
  readonly nowOwned: Set<string>;
  readonly locked: LockedReads;
}): void {
  if (change.action === "unchanged") {
    keepUnchanged({ change, definitionsDir, nowOwned, ownedNow: locked.ownedNow, refused });
    return;
  }
  if (change.action === "conflict") {
    return;
  }
  const path = definitionPath({ definitionsDir, recipeId: change.recipeId });
  const occupant = occupantAt({ path });
  const reason = writeRefusal({ change, locked, occupant });
  if (reason !== null) {
    refused.push({ reason, recipeId: change.recipeId });
    return;
  }
  if (change.action === "delist") {
    rmSync(path, { force: true });
    nowOwned.delete(change.recipeId);
    delisted.push(change.recipeId);
    return;
  }
  // Safe: the plan attaches a definition to exactly create and update.
  const definition = change.definition!;
  if (change.action === "create" && !createExclusively({ definition, path })) {
    refused.push({
      reason: "a file appeared at this path between the check and the write, so it was not overwritten",
      recipeId: change.recipeId,
    });
    return;
  }
  if (change.action === "update" && occupant.kind === "row") {
    // The plan was read before the lock was taken, so a hold placed or an `automation enable`/`disable` landed since
    // then is only on disk. Read under the lock, every operator field is carried forward whatever the plan saw.
    writeDefinition({ definition: withOperatorFields({ current: occupant.definition, wanted: definition }), path });
  }
  nowOwned.add(change.recipeId);
  (change.action === "create" ? created : updated).push(change.recipeId);
}

/**
 * Write a brand-new row without ever replacing one, even one that appears after the check above.
 *
 * `writeFileAtomic` renames a temp file into place, and a rename REPLACES whatever stands at the target —
 * right for an update, the whole defect for a create. So a create writes the temp file and then
 * `linkSync`s it into place, which fails with EEXIST rather than clobbering, and removes the temp either way.
 *
 * @param definition the row to write
 * @param path where it goes
 * @returns true when the row was written, false when a file already stood there
 */
function createExclusively({
  definition,
  path,
}: {
  readonly definition: RecipeDefinition;
  readonly path: string;
}): boolean {
  const temporary = `${path}.${String(process.pid)}.${randomUUID()}.tmp`;
  const contents = `${safeJsonStringify({ label: `recipe definition ${definition.recipeId}`, value: definition })}\n`;
  const fd = openSync(temporary, "wx");
  // ONE outer finally owns the temp file from the moment it exists. With the
  // unlink in a second, later try, an ENOSPC from writeSync or an EIO from fsyncSync propagated past it
  // and left a stray temp file behind on every failed pass. `force` because a failed link has already
  // been handled and the file must go whether or not anything reached it.
  try {
    try {
      writeSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, path);
      return true;
    } catch (cause) {
      if (isRecord(cause) && cause["code"] === "EEXIST") {
        return false;
      }
      throw cause;
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Where one row's file lives. */
function definitionPath({
  definitionsDir,
  recipeId,
}: {
  readonly definitionsDir: string;
  readonly recipeId: string;
}): string {
  return join(definitionsDir, `${recipeId}.json`);
}

/** One row, written whole and atomically so a crash mid-write cannot leave half a definition. */
function writeDefinition({ definition, path }: { readonly definition: RecipeDefinition; readonly path: string }): void {
  writeFileAtomic({
    contents: `${safeJsonStringify({ label: `recipe definition ${definition.recipeId}`, value: definition })}\n`,
    path,
  });
}
