/**
 * One spent preparation's removal, from its rename aside to the bytes it freed: the step
 * `./descriptionReviewReapStore.ts` runs once it has re-proved the preparation is still spent and its pool absent.
 *
 * The directory is renamed aside inside the preparations directory first, so nothing reaching the packet by its path
 * can register a tree against it. It is sized, and only then are its pool and its registered trees looked for once
 * more, so nothing but the remove call itself runs after that last look. A pool there, a registered tree there or a
 * registration that cannot be read, a size that cannot be read, or any throw before the remove starts, puts it back
 * under its own name. A put-back that fails, or a remove that fails part way, leaves it under its aside name, and the
 * failure names that path; a scan reads an aside name as unrecorded, so a later reap keeps it.
 */
import { randomUUID } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { sizeScratch } from "../../home/reclaim/run.js";
import { type DescriptionReviewReapError, DescriptionReviewReapErrors } from "./descriptionReviewReapErrors.js";
import { lstatIfThere, REAP_TRASH_PREFIX } from "./descriptionReviewReapScan.js";
import { anyTreeRegistered } from "./descriptionReviewReapTrees.js";
import { PACKET_REPO_DIRNAME } from "./descriptionReviewStore.js";

/**
 * Run once a preparation is renamed aside and sized, just before its pool and trees are looked for the last time; a
 * test's seam into that instant, and production passes none.
 */
export type AfterAside = (args: { directory: string; trash: string }) => void;

/**
 * Rename a preparation back from its aside name, answering `why` once it is home. When its own name is taken by
 * then the rename fails and it stays where it is, so the failure names that path.
 */
function putBack({
  directory,
  preparationId,
  trash,
  why,
}: {
  directory: string;
  preparationId: string;
  trash: string;
  why: DescriptionReviewReapError;
}): Result<never, DescriptionReviewReapError> {
  try {
    renameSync(trash, directory);
    return err(why);
  } catch (error: unknown) {
    return err(DescriptionReviewReapErrors.leftAside({ detail: errorMessage({ error }), preparationId, trash }));
  }
}

/**
 * Rename one preparation aside, size it, look for its pool and its registered trees again, and remove it.
 *
 * @param afterAside run after the rename and the sizing, so a test can move the world at that instant; production
 *   passes none
 * @param directory the preparation directory under its own name
 * @param poolRoot the pool root its packet keys to, looked for again after the rename
 * @param preparations this home's preparations directory, which the aside name is made inside
 * @returns the bytes it freed and the aside path it was removed from, or the failure that stopped it
 */
export function renameSizeAndRemove({
  afterAside,
  directory,
  poolRoot,
  preparations,
  preparationId,
}: {
  afterAside: AfterAside | undefined;
  directory: string;
  poolRoot: string;
  preparations: string;
  preparationId: string;
}): Result<{ readonly bytes: number; readonly trash: string }, DescriptionReviewReapError> {
  const aside = `${REAP_TRASH_PREFIX}${randomUUID()}`;
  const trash = join(preparations, aside);
  try {
    renameSync(directory, trash);
  } catch (error: unknown) {
    return err(DescriptionReviewReapErrors.preparationRemoveFailed({ detail: errorMessage({ error }), preparationId }));
  }
  let checked: Result<number, DescriptionReviewReapError>;
  try {
    checked = sizeThenLookAgain({ afterAside, aside, directory, poolRoot, preparationId, preparations, trash });
  } catch (error: unknown) {
    // Nothing has been removed yet, so any throw before the remove puts it back under its own name.
    const why = DescriptionReviewReapErrors.preparationRemoveFailed({ detail: errorMessage({ error }), preparationId });
    return putBack({ directory, preparationId, trash, why });
  }
  if (checked.isErr()) {
    return putBack({ directory, preparationId, trash, why: checked.error });
  }
  try {
    rmSync(trash, { force: true, recursive: true });
  } catch (error: unknown) {
    // The remove may have taken part of it, so it stays under its aside name, which the failure says.
    return err(DescriptionReviewReapErrors.leftAside({ detail: errorMessage({ error }), preparationId, trash }));
  }
  return ok({ bytes: checked.value, trash });
}

/**
 * Size a preparation already renamed aside, then look for its pool and its registered trees once more, last, so
 * the only window left before the remove is the remove call itself.
 *
 * @returns the bytes it holds, or why it has to go back under its own name
 */
function sizeThenLookAgain({
  afterAside,
  aside,
  directory,
  poolRoot,
  preparationId,
  preparations,
  trash,
}: {
  afterAside: AfterAside | undefined;
  aside: string;
  directory: string;
  poolRoot: string;
  preparationId: string;
  preparations: string;
  trash: string;
}): Result<number, DescriptionReviewReapError> {
  const sized = sizeScratch({ absolute: preparations, relativePath: aside });
  if (sized.isErr()) {
    // A figure nobody measured is never journalled: the directory goes back under its own name, untouched.
    return err(DescriptionReviewReapErrors.preparationRemoveFailed({ detail: sized.error.message, preparationId }));
  }
  afterAside?.({ directory, trash });
  if (lstatIfThere({ path: poolRoot }) !== undefined) {
    return err(DescriptionReviewReapErrors.poolAppeared({ preparationId }));
  }
  // A tree registered before the rename is listed here. A `git worktree add` started after it cannot register,
  // since the packet's own path is gone; one already running across the rename is the residue the reap doc names.
  if (anyTreeRegistered({ repoRoot: join(trash, PACKET_REPO_DIRNAME) })) {
    return err(DescriptionReviewReapErrors.treeRegistered({ preparationId }));
  }
  return ok(sized.value.bytes);
}
