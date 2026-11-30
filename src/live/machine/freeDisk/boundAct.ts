/**
 * `machine free-disk`'s two file system acts, bound to the inode the plan captured rather than to a path name.
 * A recheck and an act on a path are two system calls, so a path swapped between them would otherwise be acted
 * on. Each act therefore RENAMES first — a rename moves whatever object the name holds at that instant, atomically
 * — and then compares the moved object's device and inode with the plan's. A mismatch renames it back and refuses
 * as `PLAN_CHANGED`, so the object an act destroys or moves is always the one the plan read.
 *
 * Identity is not contents. A removal therefore runs its held check on the moved tree before deleting it —
 * `heldTreeGuard.ts` for the pre-setup copy's git invariant — and a refused tree is renamed back, never deleted.
 */
import { lstatSync, mkdtempSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { type FreeDiskError, FreeDiskErrors } from "./errors.js";
import type { PathIdentity } from "./types.js";

/** Whether the object now at `path` is the one the plan captured; an unreadable path is not. */
function holdsIdentity({ path, identity }: { path: string; identity: PathIdentity }): boolean {
  try {
    const stats = lstatSync(path);
    return stats.dev === identity.dev && stats.ino === identity.ino;
  } catch {
    return false;
  }
}

/** Rename `from` to `to`, then refuse — renaming back — unless what moved is the planned object. */
function renameBound({
  from,
  to,
  identity,
}: {
  from: string;
  to: string;
  identity: PathIdentity;
}): Result<true, FreeDiskError> {
  try {
    renameSync(from, to);
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path: from }));
  }
  if (holdsIdentity({ identity, path: to })) {
    return ok(true);
  }
  try {
    renameSync(to, from);
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path: to }));
  }
  return err(FreeDiskErrors.planChanged({ path: from, what: "a different object took its name before the act" }));
}

/** A removal's last check on the tree it moved aside, handed the tree's path inside the holding directory. */
export type HeldTreeCheck = (input: { path: string }) => Result<true, FreeDiskError>;

/**
 * Put a tree the held check refused back at its own name, deleting none of its contents. Anything already
 * standing at that name is left alone — a rename would replace an empty directory there — so the tree stays held,
 * and the failure names where it sits. A restored tree's now-empty holding directory is removed with `rmdir`,
 * which removes nothing else.
 *
 * The look and the rename are two calls, and Node has no exclusive rename, so an EMPTY directory made at the old
 * name in the instant between them is replaced. That is the whole residue: a rename onto a non-empty directory
 * fails `ENOTEMPTY` and onto anything that is not a directory fails `ENOTDIR`, so no file and nothing with
 * contents can be lost to it, and the tree then stays held.
 *
 * @param refusal the held check's refusal, returned once the tree is back
 * @returns always an error: the refusal itself once restored, or `APPLY_FAILED` naming where the tree remains
 */
function restoreRefused({
  path,
  held,
  holding,
  refusal,
}: {
  path: string;
  held: string;
  holding: string;
  refusal: FreeDiskError;
}): Result<never, FreeDiskError> {
  const stays = ({ why }: { why: string }): Result<never, FreeDiskError> =>
    err(
      FreeDiskErrors.applyFailed({
        cause: new Error(`${refusal.message}; it stays at ${held}, since ${why}`),
        path: held,
      }),
    );
  try {
    lstatSync(path);
    return stays({ why: `something already stands at ${path}` });
  } catch (cause: unknown) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) {
      return stays({ why: `${path} could not be read: ${String(cause)}` });
    }
  }
  try {
    renameSync(held, path);
  } catch (cause: unknown) {
    return stays({ why: `renaming it back failed: ${String(cause)}` });
  }
  try {
    rmdirSync(holding);
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path: holding }));
  }
  return err(refusal);
}

/**
 * Remove a directory tree only when it is still the object the plan read and its held check admits it: rename it
 * into a fresh sibling directory, check its device and inode there, run `checkHeld` on the moved tree, and only
 * then remove the sibling. A refused tree is put back at its own name, never deleted.
 *
 * @param identity the device and inode the plan captured for `path`
 * @param checkHeld the guard run on the moved tree before anything is deleted
 * @returns `true` once removed, or the refusal or failure that left it in place
 */
export function removeBoundTree({
  path,
  identity,
  checkHeld,
}: {
  path: string;
  identity: PathIdentity;
  checkHeld: HeldTreeCheck;
}): Result<true, FreeDiskError> {
  let holding: string;
  try {
    holding = mkdtempSync(join(dirname(path), ".free-disk-"));
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path }));
  }
  const held = join(holding, basename(path));
  const moved = renameBound({ from: path, identity, to: held });
  if (moved.isErr()) {
    // rmdir only ever removes an EMPTY directory, so a failed rename back leaves the object where it is.
    try {
      rmdirSync(holding);
    } catch {
      // The holding directory stays beside the target; the refusal already names what happened.
    }
    return err(moved.error);
  }
  const admitted = checkHeld({ path: held });
  if (admitted.isErr()) {
    return restoreRefused({ held, holding, path, refusal: admitted.error });
  }
  try {
    rmSync(holding, { force: false, recursive: true });
    return ok(true);
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path: holding }));
  }
}

/**
 * Move an application bundle into the Trash only when it is still the object the plan read, putting it back
 * when the moved object is not.
 *
 * @param destination the Trash path the plan derived and checked free
 * @param identity the device and inode the plan captured for `source`
 * @returns `true` once moved, or the refusal or failure that left it in place
 */
export function moveBoundToTrash({
  source,
  destination,
  identity,
}: {
  source: string;
  destination: string;
  identity: PathIdentity;
}): Result<true, FreeDiskError> {
  return renameBound({ from: source, identity, to: destination });
}
