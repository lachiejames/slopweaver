/**
 * What `automation retire` does with the definition file standing at a managed resync id it has just retired.
 *
 * Retirement is the owner's word that no row should run here, never authority to delete a file `register-resyncs` did
 * not write. So the file goes only when the ownership file records this install's registrar writing it, and the id
 * leaves that ownership file with it: an id still owned after its file is gone would let a later pass delist a file
 * somebody writes at that id by hand. A file nobody recorded writing, one the parser refused, a row read from a file
 * not named for it, and any file while the ownership record itself cannot be read are reported and left, the last
 * saying the record was unreadable rather than calling the file somebody's. None of them fires while the id stays retired, because every firing
 * reader drops a retired id's file (`live/automation/definitionStore.ts`'s `withoutRetiredRows`).
 *
 * The caller holds the definition hold lock, the one `register-resyncs` writes under, so the ownership file read here
 * is the one that pass would read.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import { stateHomePaths } from "../../stateHome.js";
import { loadRecipeDefinitions } from "../automation/definitionStore.js";
import { retirementTarget } from "../automation/retirement.js";
import { readOwnershipRecord, writeOwnedResyncIds } from "./ownershipRecord.js";

/** What became of the file at a retired managed resync id. */
export type RetiredResyncFile =
  | { readonly kind: "absent" }
  | { readonly kind: "removed"; readonly file: string }
  | { readonly kind: "left"; readonly why: string };

/**
 * Remove the file at a retired managed resync id when this install's registrar wrote it, and release its ownership.
 *
 * @param home the state home the retirement was recorded in
 * @param recipeId the managed resync id just retired
 * @returns what became of the file, or why removing an owned one failed
 */
export function settleRetiredResyncFile({
  home,
  recipeId,
}: {
  readonly home: string;
  readonly recipeId: string;
}): Result<RetiredResyncFile, string> {
  const paths = stateHomePaths({ home }).live.recipe;
  const record = readOwnershipRecord({ ownedPath: paths.resyncOwnedJson });
  const owned = record.kind === "read" ? record.recipeIds : [];
  const store = loadRecipeDefinitions({ board: null, directory: paths.definitionsDir });
  const target = retirementTarget({
    definitionFiles: store.definitionFiles,
    definitionIds: store.definitions.map((definition) => definition.recipeId),
    recipeId,
    rejected: store.rejected.map((rejection) => ({ file: rejection.file, why: rejection.error.message })),
  });
  if (target.isErr()) {
    return ok({ kind: "left", why: `${target.error.message} — left in place` });
  }
  const isOwned = owned.includes(recipeId);
  if (target.value !== null && record.kind === "unreadable") {
    return ok({
      kind: "left",
      why: `the ownership record at ${paths.resyncOwnedJson} could not be read (${record.why}), so whether \`register-resyncs\` wrote ${target.value} is unknown — left in place`,
    });
  }
  if (target.value !== null && !isOwned) {
    return ok({
      kind: "left",
      why: `no \`register-resyncs\` pass on this install recorded writing ${target.value}, so it is somebody's row — left in place`,
    });
  }
  try {
    if (target.value !== null) {
      rmSync(join(paths.definitionsDir, target.value));
    }
    if (isOwned) {
      writeOwnedResyncIds({ ownedPath: paths.resyncOwnedJson, recipeIds: owned.filter((id) => id !== recipeId) });
    }
  } catch (cause) {
    return err(errorMessage({ error: cause }));
  }
  return ok(target.value === null ? { kind: "absent" } : { file: target.value, kind: "removed" });
}
