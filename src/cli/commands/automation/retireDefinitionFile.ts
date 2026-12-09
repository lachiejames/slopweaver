/**
 * What `automation retire` does with a retired row's definition, once the registry records the retirement.
 *
 * A declared standing row's definition row is found under the definition hold lock BEFORE the registry is written, so
 * an unparseable one refuses the retirement rather than being deleted unread, and goes after it — by one
 * compare-and-delete on the revision found then, so a row edited in between is refused rather than removed. A managed
 * resync row is judged after the write instead, and goes only when `register-resyncs` recorded writing it
 * (`live/resync/retiredRowFile.ts`): one nobody can read, or somebody's hand-written row, is left and reported rather
 * than refusing the retirement the owner asked for.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { RecipeDefinitionPort } from "../../../live/automation/definitionPort.js";
import { retirementTarget } from "../../../live/automation/retirement.js";
import { settleRetiredResyncFile } from "../../../live/resync/retiredRowFile.js";
import type { ResyncOwnedPort } from "../../../live/resync/resyncOwnedPort.js";
import { isManagedResyncId } from "../../../live/resync/target.js";

/** The standing row a retirement removes: where it sits, and the revision its removal is pinned to. */
export interface StandingDefinition {
  readonly file: string;
  readonly revision: number;
}

/**
 * The standing row's definition a retirement removes, read under the lock — `null` when this install has none, and
 * always `null` for a managed resync id, whose row is settled after the registry write.
 *
 * @param home the state home whose store is read
 * @param recipeId the row being retired
 * @param definitions the definitions register's port
 * @returns the row and its revision, `null`, or why the store cannot say which row is the one to remove
 */
export async function definitionTarget({
  home,
  recipeId,
  definitions,
}: {
  readonly home: string;
  readonly recipeId: string;
  readonly definitions: RecipeDefinitionPort;
}): Promise<Result<StandingDefinition | null, string>> {
  if (isManagedResyncId({ recipeId })) {
    return ok(null);
  }
  const stored = await definitions.get({ home, recipeId });
  if (stored.isErr()) {
    return err(stored.error.message);
  }
  const row = stored.value;
  const parsedIds = row !== undefined && row.definition.isOk() ? [recipeId] : [];
  const target = retirementTarget({
    definitionFiles: parsedIds.map((id) => `${id}.json`),
    definitionIds: parsedIds,
    recipeId,
    rejected:
      row !== undefined && row.definition.isErr()
        ? [{ file: `${recipeId}.json`, why: row.definition.error.message }]
        : [],
  });
  if (target.isErr()) {
    return err(target.error.message);
  }
  if (target.value === null || row === undefined) {
    return ok(null);
  }
  return ok({ file: target.value, revision: row.revision });
}

/**
 * Settle the retired row's definition, answering the line to print or why a row that should go is still there.
 *
 * @param home the state home whose store is written
 * @param recipeId the row just retired
 * @param standing what {@link definitionTarget} found under the lock before the registry was written
 * @param definitions the definitions register's port
 * @param resyncOwned the resync ownership record's port, for a managed resync row
 * @returns the outcome line, or why removing the row failed
 */
export async function settleDefinition({
  home,
  recipeId,
  standing,
  definitions,
  resyncOwned,
}: {
  readonly home: string;
  readonly recipeId: string;
  readonly standing: StandingDefinition | null;
  readonly definitions: RecipeDefinitionPort;
  readonly resyncOwned: ResyncOwnedPort;
}): Promise<Result<string, string>> {
  if (isManagedResyncId({ recipeId })) {
    const settled = await settleRetiredResyncFile({ definitions, home, recipeId, resyncOwned });
    return settled.map((outcome) => {
      if (outcome.kind === "left") {
        return `${recipeId} is retired and never fired here, but its definition is not removed: ${outcome.why}`;
      }
      return outcome.kind === "removed"
        ? `removed ${outcome.file}; a firing already running is not cancelled`
        : `${recipeId} had no definition on this install`;
    });
  }
  if (standing === null) {
    return ok(`${recipeId} had no definition on this install`);
  }
  const removed = await definitions.remove({ expectedRevision: standing.revision, home, recipeId });
  if (removed.isErr()) {
    return err(removed.error.message);
  }
  return ok(`removed ${standing.file}; a firing already running is not cancelled`);
}
