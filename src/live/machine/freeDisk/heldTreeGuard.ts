/**
 * A removal's last check, run on the tree `boundAct.ts` has already renamed into its holding directory and before
 * anything is deleted. The recheck before the act is a separate call from the rename, so a `.git` made inside the
 * copy between them would otherwise be removed with it; the rename's device and inode check proves the same
 * directory moved, never that its contents stayed git-free. Running the git checks on the moved object closes the
 * old-path half of that window: a writer reaching the copy by its old name after the rename makes a new object
 * there and cannot reach the tree being removed.
 *
 * What it does not close, stated rather than claimed: a writer already holding a descriptor or working directory
 * inside the copy can still make a `.git` during the walk, which is no atomic snapshot of the contents, or after
 * it and before the recursive removal. This command does not write into the copy.
 */
import { err, ok, type Result } from "#lib/result.js";

import { gitEntriesInside, insideGitRepository } from "./beforeSetupRead.js";
import { type FreeDiskError, FreeDiskErrors } from "./errors.js";
import type { RemoveTreeGuard } from "./types.js";

/**
 * Whether the moved tree still meets its removal's guard: `none` admits without reading anything, and
 * `no-git-repository` admits only a tree with no `.git` entry inside it and no repository enclosing it.
 *
 * @param path where the tree sits now, inside its holding directory
 * @param reportedPath the declared path a refusal names, so the owner reads the copy's own name
 * @returns `true` when admitted, `GIT_REPOSITORY_REFUSED`, or the read that failed
 */
export function checkHeldTree({
  guard,
  path,
  reportedPath,
}: {
  guard: RemoveTreeGuard;
  path: string;
  reportedPath: string;
}): Result<true, FreeDiskError> {
  if (guard === "none") {
    return ok(true);
  }
  const entries = gitEntriesInside({ root: path });
  if (entries.isErr()) {
    return err(entries.error);
  }
  if (entries.value > 0) {
    return err(FreeDiskErrors.gitRepositoryRefused({ path: reportedPath }));
  }
  const inside = insideGitRepository({ dir: path });
  if (inside.isErr()) {
    return err(inside.error);
  }
  if (inside.value) {
    return err(FreeDiskErrors.gitRepositoryRefused({ path: reportedPath }));
  }
  return ok(true);
}
