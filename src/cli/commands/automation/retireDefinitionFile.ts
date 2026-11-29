/**
 * What `automation retire` does with a retired row's definition file, once the registry records the retirement.
 *
 * A declared standing row's canonical `<recipeId>.json` is found under the definition hold lock BEFORE the registry is
 * written, so an unparseable or duplicated one refuses the retirement rather than being deleted unread, and goes
 * after it. A managed resync row's file is judged after the write instead, and goes only when `register-resyncs`
 * recorded writing it (`live/resync/retiredRowFile.ts`): one nobody can read, or somebody's hand-written row, is
 * left and reported rather than refusing the retirement the owner asked for.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";

import { err, ok, type Result } from "#lib/result.js";
import { errorMessage } from "../../../lib/errorMessage.js";
import { loadRecipeDefinitions } from "../../../live/automation/definitionStore.js";
import { retirementTarget } from "../../../live/automation/retirement.js";
import { settleRetiredResyncFile } from "../../../live/resync/retiredRowFile.js";
import { isManagedResyncId } from "../../../live/resync/target.js";
import { stateHomePaths } from "../../../stateHome.js";

/**
 * The standing row's definition file a retirement removes, read under the lock — `null` when this install has none,
 * and always `null` for a managed resync id, whose file is settled after the registry write.
 *
 * @param recipeId the row being retired
 * @returns the file name, `null`, or why the store cannot say which file is the row's
 */
export function definitionTarget({
  home,
  recipeId,
}: {
  readonly home: string;
  readonly recipeId: string;
}): Result<string | null, string> {
  if (isManagedResyncId({ recipeId })) {
    return ok(null);
  }
  const store = loadRecipeDefinitions({ board: null, directory: stateHomePaths({ home }).live.recipe.definitionsDir });
  return retirementTarget({
    definitionFiles: store.definitionFiles,
    definitionIds: store.definitions.map((definition) => definition.recipeId),
    recipeId,
    rejected: store.rejected.map((rejection) => ({ file: rejection.file, why: rejection.error.message })),
  }).mapErr((error) => error.message);
}

/** Remove the canonical definition file, or say why it is still there. */
function removeDefinition({ home, file }: { readonly home: string; readonly file: string }): Result<void, string> {
  try {
    rmSync(join(stateHomePaths({ home }).live.recipe.definitionsDir, file));
    return ok(undefined);
  } catch (cause) {
    return err(errorMessage({ error: cause }));
  }
}

/**
 * Settle the retired row's definition file, answering the line to print or why a file that should go is still there.
 *
 * @param recipeId the row just retired
 * @param standingFile what {@link definitionTarget} found under the lock before the registry was written
 * @returns the outcome line, or why removing the file failed
 */
export function settleDefinition({
  home,
  recipeId,
  standingFile,
}: {
  readonly home: string;
  readonly recipeId: string;
  readonly standingFile: string | null;
}): Result<string, string> {
  if (isManagedResyncId({ recipeId })) {
    return settleRetiredResyncFile({ home, recipeId }).map((settled) => {
      if (settled.kind === "left") {
        return `${recipeId} is retired and never fired here, but its file is not removed: ${settled.why}`;
      }
      return settled.kind === "removed"
        ? `removed ${settled.file}; a firing already running is not cancelled`
        : `${recipeId} had no definition file on this install`;
    });
  }
  if (standingFile === null) {
    return ok(`${recipeId} had no definition file on this install`);
  }
  return removeDefinition({ file: standingFile, home }).map(
    () => `removed ${standingFile}; a firing already running is not cancelled`,
  );
}
