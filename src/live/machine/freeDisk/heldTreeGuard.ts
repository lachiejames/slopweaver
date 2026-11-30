/**
 * A removal's last check and its delete, both run on the tree `boundAct.ts` has already renamed into its holding
 * directory. The recheck before the act is a separate call from the rename, so a `.git` made inside the copy
 * between them would otherwise be removed with it; the rename's device and inode check proves the same directory
 * moved, never that its contents stayed git-free. Running the git checks on the moved object closes the old-path
 * half of that window: a writer reaching the copy by its old name after the rename makes a new object there and
 * cannot reach the tree being removed.
 *
 * The check is a walk, no atomic snapshot of the contents, so a writer already holding a descriptor or working
 * directory inside the copy could still make a `.git` in a part it had passed, or after it. The pre-setup copy is
 * therefore deleted by `gitRefusingDelete.ts`, which refuses a `.git` in every listing it deletes from and stops
 * on an entry added after one; that module's header states what it still does not close. This command does not
 * write into the copy.
 */
import { rmSync } from "node:fs";

import { err, ok, type Result } from "#lib/result.js";

import { gitEntriesInside, insideGitRepository } from "./beforeSetupRead.js";
import { type FreeDiskError, FreeDiskErrors } from "./errors.js";
import { deleteRefusingGit } from "./gitRefusingDelete.js";
import type { PathIdentity, RemoveTreeGuard } from "./types.js";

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

/**
 * Delete a moved tree its check admitted: `none` with a recursive `rmSync`, since a cache may legitimately hold a
 * `.git`, and `no-git-repository` with the delete that refuses one as it goes.
 *
 * @param path where the tree sits now, inside its holding directory
 * @param identity the device and inode the plan captured, which the guarded delete pins the tree's root to
 * @param reportedPath the declared path a refusal names, so the owner reads the copy's own name
 * @returns `true` once deleted, or what stopped the delete part-way
 */
export function deleteHeldTree({
  guard,
  path,
  identity,
  reportedPath,
}: {
  guard: RemoveTreeGuard;
  path: string;
  identity: PathIdentity;
  reportedPath: string;
}): Result<true, FreeDiskError> {
  if (guard === "no-git-repository") {
    return deleteRefusingGit({ identity, reportedPath, root: path });
  }
  try {
    rmSync(path, { force: false, recursive: true });
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path }));
  }
  return ok(true);
}
