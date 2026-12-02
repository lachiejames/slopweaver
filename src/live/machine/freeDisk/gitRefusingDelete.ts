/**
 * The pre-setup copy's delete, which keeps checking the git invariant while it deletes rather than trusting the
 * walk `heldTreeGuard.ts` ran just before it. A recursive `rmSync` deletes whatever the tree holds when it gets
 * there, so a `.git` a writer made in a part the guard's walk had already passed, or after it, went with the rest.
 *
 * This walk lists each directory once, refuses the moment that listing holds an entry named `.git` (any type,
 * deleting none of that directory's entries), unlinks every other non-directory without following it, descends
 * into real directories only, and then removes the directory with `rmdir`, which removes nothing but an EMPTY
 * directory: an entry added after the listing fails it `ENOTEMPTY` and stops the delete. Each directory is read
 * between two `lstat`s of its own name, and a name that is not the same real directory on both sides, one on
 * another device than the tree's root (a mount point), or a root that is no longer the inode the plan captured,
 * stops the delete as `PLAN_CHANGED` rather than deleting through whatever it now is. The walk keeps its own
 * stack, so a deep tree cannot exhaust the call stack.
 *
 * What it does not close, stated rather than claimed: every call is by path, since Node has no `openat` or
 * `unlinkat`, so a directory swapped for a link and back again between its two `lstat`s, or swapped for a link or
 * another directory after its listing, is reached through whatever the name then holds. A `.git` made and taken
 * away again before the `rmdir` that would have seen it is never observed, though nothing here deleted it. The
 * enclosing-repository half of the guard is not rechecked: this walk sees only what is under its root. What a
 * stopped delete already removed stays removed; the caller puts the rest back.
 */
import { type Dirent, lstatSync, readdirSync, rmdirSync, type Stats, unlinkSync } from "node:fs";
import { join, relative } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { GIT_ENTRY_NAME } from "./beforeSetupRead.js";
import { type FreeDiskError, FreeDiskErrors } from "./errors.js";
import type { PathIdentity } from "./types.js";

/** One step of the walk: list a directory, unlink a non-directory, or remove a directory its steps emptied. */
type DeleteStep =
  | { readonly kind: "visit"; readonly path: string }
  | { readonly kind: "unlink"; readonly path: string }
  | { readonly kind: "rmdir"; readonly path: string };

/**
 * List one directory between two `lstat`s of its own name, refusing a name that is not the same real directory
 * on both sides, that sits on another device than the tree's root, or — for the root itself — that is not the
 * inode the plan captured.
 *
 * @param rootDev the device the tree's root sits on
 * @param pinnedIno the inode the plan captured for the root, given only when `dir` is the root
 * @returns the listing, or the read or change that stopped it
 */
function listStable({
  dir,
  rootDev,
  pinnedIno,
}: {
  dir: string;
  rootDev: number;
  pinnedIno: number | undefined;
}): Result<readonly Dirent[], FreeDiskError> {
  let before: Stats;
  let entries: readonly Dirent[];
  let after: Stats;
  try {
    before = lstatSync(dir);
    entries = readdirSync(dir, { withFileTypes: true });
    after = lstatSync(dir);
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path: dir }));
  }
  const sameRealDirectory =
    before.isDirectory() && after.isDirectory() && before.dev === after.dev && before.ino === after.ino;
  if (!sameRealDirectory) {
    return err(
      FreeDiskErrors.planChanged({ path: dir, what: "it stopped being the same real directory while it was deleted" }),
    );
  }
  if (before.dev !== rootDev) {
    return err(FreeDiskErrors.planChanged({ path: dir, what: "it is on another device than the tree being deleted" }));
  }
  if (pinnedIno !== undefined && before.ino !== pinnedIno) {
    return err(FreeDiskErrors.planChanged({ path: dir, what: "it is not the directory the plan captured" }));
  }
  return ok(entries);
}

/** What one walk shares across its steps. */
interface DeleteWalk {
  readonly root: string;
  readonly rootDev: number;
  readonly rootIno: number;
  readonly reportedPath: string;
  readonly afterListing: ((input: { dir: string }) => void) | undefined;
}

/**
 * List one directory and refuse it when the listing holds a `.git`; otherwise hand back its entries' steps with
 * its own `rmdir` beneath them, so that runs only once all of them are done.
 *
 * @returns the steps to push, or the read, change or `.git` that stopped the walk
 */
function visitDirectory({ walk, dir }: { walk: DeleteWalk; dir: string }): Result<DeleteStep[], FreeDiskError> {
  const pinnedIno = dir === walk.root ? walk.rootIno : undefined;
  const listed = listStable({ dir, pinnedIno, rootDev: walk.rootDev });
  if (listed.isErr()) {
    return err(listed.error);
  }
  if (listed.value.some((entry) => entry.name === GIT_ENTRY_NAME)) {
    const found = relative(walk.root, join(dir, GIT_ENTRY_NAME));
    return err(FreeDiskErrors.gitFoundWhileDeleting({ found, path: walk.reportedPath }));
  }
  if (walk.afterListing !== undefined) {
    walk.afterListing({ dir });
  }
  const steps: DeleteStep[] = [{ kind: "rmdir", path: dir }];
  for (const entry of listed.value) {
    steps.push({ kind: entry.isDirectory() ? "visit" : "unlink", path: join(dir, entry.name) });
  }
  return ok(steps);
}

/**
 * Carry out one step: a listing hands back the steps it found, an unlink or `rmdir` hands back none.
 *
 * @returns the steps to push, or what stopped the walk — `APPLY_FAILED` naming the path a removal failed on
 */
function runStep({ walk, step }: { walk: DeleteWalk; step: DeleteStep }): Result<DeleteStep[], FreeDiskError> {
  if (step.kind === "visit") {
    return visitDirectory({ dir: step.path, walk });
  }
  try {
    if (step.kind === "unlink") {
      unlinkSync(step.path);
    } else {
      rmdirSync(step.path);
    }
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path: step.path }));
  }
  return ok([]);
}

/**
 * Delete a held tree, stopping at the first `.git` it lists and at any entry added to a directory after that
 * directory was listed. Nothing named `.git` is ever deleted by it.
 *
 * @param root the tree as it sits in its holding directory
 * @param identity the device and inode the plan captured for the tree, which its root must still hold
 * @param reportedPath the declared path a refusal names, so the owner reads the copy's own name
 * @param afterListing a test's writer, run after each listing and before any of that directory's entries goes
 * @returns `true` once the whole tree is gone, or what stopped it — `GIT_REPOSITORY_REFUSED` for a `.git`,
 *   `PLAN_CHANGED` for a directory that stopped being itself, `APPLY_FAILED` for anything else
 */
export function deleteRefusingGit({
  root,
  identity,
  reportedPath,
  afterListing,
}: {
  root: string;
  identity: PathIdentity;
  reportedPath: string;
  afterListing?: (input: { dir: string }) => void;
}): Result<true, FreeDiskError> {
  const walk: DeleteWalk = { afterListing, reportedPath, root, rootDev: identity.dev, rootIno: identity.ino };
  const steps: DeleteStep[] = [{ kind: "visit", path: root }];
  while (steps.length > 0) {
    const next = runStep({ step: steps.pop()!, walk });
    if (next.isErr()) {
      return err(next.error);
    }
    for (const found of next.value) {
      steps.push(found);
    }
  }
  return ok(true);
}
