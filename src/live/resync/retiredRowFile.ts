/**
 * What `automation retire` does with the definition row standing at a managed resync id it has just retired.
 *
 * Retirement is the owner's word that no row should run here, never authority to delete a row `register-resyncs` did
 * not write. So the row goes only when the ownership record records this install's registrar writing it, and the id
 * leaves that ownership record with it: an id still owned after its row is gone would let a later pass delist a row
 * somebody writes at that id by hand. A row nobody recorded writing, one the parser refused, and any row while the
 * ownership record itself cannot be read are reported and left, the last saying the record was unreadable rather than
 * calling the row somebody's. None of them fires while the id stays retired, because every firing reader drops a
 * retired id's row (`live/automation/definitionStore.ts`'s `withoutRetiredRows`).
 *
 * The caller holds the definition hold lock, the one `register-resyncs` writes under, so the ownership record read
 * here is the one that pass would read. The removal is one compare-and-delete on the revision read here, never
 * retried.
 */
import { err, ok, type Result } from "../../lib/result.js";
import type { RecipeDefinitionPort } from "../automation/definitionPort.js";
import { retirementTarget } from "../automation/retirement.js";
import type { ResyncOwnedPort } from "./resyncOwnedPort.js";

/** What became of the row at a retired managed resync id. */
export type RetiredResyncFile =
  | { readonly kind: "absent" }
  | { readonly kind: "removed"; readonly file: string }
  | { readonly kind: "left"; readonly why: string };

/**
 * Remove the row at a retired managed resync id when this install's registrar wrote it, and release its ownership.
 *
 * @param home the state home the retirement was recorded in
 * @param recipeId the managed resync id just retired
 * @param definitions the definitions register's port
 * @param resyncOwned the ownership record's port
 * @returns what became of the row, or why removing an owned one failed
 */
export async function settleRetiredResyncFile({
  home,
  recipeId,
  definitions,
  resyncOwned,
}: {
  readonly home: string;
  readonly recipeId: string;
  readonly definitions: RecipeDefinitionPort;
  readonly resyncOwned: ResyncOwnedPort;
}): Promise<Result<RetiredResyncFile, string>> {
  const record = await resyncOwned.read({ home });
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
    return ok({ kind: "left", why: `${target.error.message} — left in place` });
  }
  if (target.value !== null && record.isErr()) {
    return ok({
      kind: "left",
      why: `the ownership record could not be read (${record.error.message}), so whether \`register-resyncs\` wrote ${target.value} is unknown — left in place`,
    });
  }
  const owned = record.isOk() ? record.value.recipeIds : [];
  const isOwned = owned.includes(recipeId);
  if (target.value !== null && !isOwned) {
    return ok({
      kind: "left",
      why: `no \`register-resyncs\` pass on this install recorded writing ${target.value}, so it is somebody's row — left in place`,
    });
  }
  if (target.value !== null && row !== undefined) {
    const removed = await definitions.remove({ expectedRevision: row.revision, home, recipeId });
    if (removed.isErr()) {
      return err(removed.error.message);
    }
  }
  if (isOwned && record.isOk()) {
    const released = await resyncOwned.replace({
      expectedRevision: record.value.revision,
      home,
      recipeIds: owned.filter((id) => id !== recipeId),
    });
    if (released.isErr()) {
      return err(released.error.message);
    }
  }
  return ok(target.value === null ? { kind: "absent" } : { file: target.value, kind: "removed" });
}
