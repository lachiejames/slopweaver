/**
 * `machine free-disk`'s two file system acts, bound to the inode the plan captured rather than to a path name.
 * A recheck and an act on a path are two system calls, so a path swapped between them would otherwise be acted
 * on. Each act therefore RENAMES first — a rename moves whatever object the name holds at that instant, atomically
 * — and then compares the moved object's device and inode with the plan's. A mismatch renames it back and refuses
 * as `PLAN_CHANGED`, so the object an act destroys or moves is always the one the plan read. A rename back first
 * looks at the old name (`restoreMoved`): when something already stands there, the object stays where it was
 * moved and `APPLY_FAILED` names where.
 *
 * Identity is not contents. A removal therefore runs its held check on the moved tree before deleting it, and
 * deletes it through a seam — `heldTreeGuard.ts` for both halves of the pre-setup copy's git invariant. A refused
 * tree is renamed back, never deleted, and so is what remains of one whose delete stopped part-way.
 */
import { lstatSync, mkdtempSync, renameSync, rmdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { isNotFoundError } from "#lib/presentFile.js";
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

/**
 * Put an object an act moved back at its old name, but only when that name is free: anything standing there —
 * a second writer's file, say — is left alone, so the object stays where it was moved and the failure names
 * where it sits. Every rename back in this module goes through here, so none of them can replace what another
 * writer made at the old name in the meantime.
 *
 * The look and the rename are two calls, and Node has no exclusive rename, so an object made at the old name in
 * the instant between them can still be replaced when `rename` accepts it: an EMPTY directory when the moved
 * object is a directory, or a file or link when it is not. Anything else makes the rename fail — `ENOTEMPTY` onto
 * a non-empty directory, `ENOTDIR` or `EISDIR` across kinds — and the object then stays where it was moved.
 *
 * @internal — exported so the no-overwrite behaviour is tested directly on a real occupied name.
 * @param movedPath where the act moved the object, and where it stays on any failure
 * @param oldPath the name the object is put back at
 * @param failure the refusal that called for the rename back, carried in the message when it cannot happen
 * @returns `true` once restored, or `APPLY_FAILED` naming where the object remains and why
 */
export function restoreMoved({
  movedPath,
  oldPath,
  failure,
}: {
  movedPath: string;
  oldPath: string;
  failure: FreeDiskError;
}): Result<true, FreeDiskError> {
  const stays = ({ why }: { why: string }): Result<never, FreeDiskError> =>
    err(
      FreeDiskErrors.applyFailed({
        cause: new Error(`${failure.message}; it stays at ${movedPath}, since ${why}`),
        path: movedPath,
      }),
    );
  try {
    lstatSync(oldPath);
    return stays({ why: `something already stands at ${oldPath}` });
  } catch (cause: unknown) {
    if (!isNotFoundError({ error: cause })) {
      return stays({ why: `${oldPath} could not be read: ${String(cause)}` });
    }
  }
  try {
    renameSync(movedPath, oldPath);
  } catch (cause: unknown) {
    return stays({ why: `renaming it back failed: ${String(cause)}` });
  }
  return ok(true);
}

/** Rename `from` to `to`, then refuse — renaming back when `from` is still free — unless what moved is the planned object. */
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
  const changed = FreeDiskErrors.planChanged({ path: from, what: "a different object took its name before the act" });
  const restored = restoreMoved({ failure: changed, movedPath: to, oldPath: from });
  if (restored.isErr()) {
    return err(restored.error);
  }
  return err(changed);
}

/** A removal's last check on the tree it moved aside, handed the tree's path inside the holding directory. */
export type HeldTreeCheck = (input: { path: string }) => Result<true, FreeDiskError>;

/** A removal's delete of the tree its check admitted, handed the same path; a failure may leave part of it. */
export type HeldTreeDelete = (input: { path: string }) => Result<true, FreeDiskError>;

/**
 * Put a tree the held check refused, or whatever a stopped delete left of it, back at its own name through
 * `restoreMoved`, deleting nothing more, and remove its now-empty holding directory with `rmdir`, which removes
 * nothing else. A tree that cannot go back stays held, and the failure names where it sits.
 *
 * @param refusal the held check's refusal or the delete's failure, returned once the tree is back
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
  const restored = restoreMoved({ failure: refusal, movedPath: held, oldPath: path });
  if (restored.isErr()) {
    return err(restored.error);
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
 * into a fresh sibling directory, check its device and inode there, run `checkHeld` on the moved tree, then
 * `deleteHeld` it and `rmdir` the emptied sibling. A refused tree is put back at its own name, never deleted, and
 * so is what remains of one whose delete stopped part-way. The sibling's own `rmdir` runs after the tree is gone,
 * so its failure is an `APPLY_FAILED` with nothing left to put back.
 *
 * @param identity the device and inode the plan captured for `path`
 * @param checkHeld the guard run on the moved tree before anything is deleted
 * @param deleteHeld the delete run on the moved tree once `checkHeld` admits it
 * @returns `true` once removed, or the refusal or failure that left it, or what remains of it, in place
 */
export function removeBoundTree({
  path,
  identity,
  checkHeld,
  deleteHeld,
}: {
  path: string;
  identity: PathIdentity;
  checkHeld: HeldTreeCheck;
  deleteHeld: HeldTreeDelete;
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
  const deleted = deleteHeld({ path: held });
  if (deleted.isErr()) {
    return restoreRefused({ held, holding, path, refusal: deleted.error });
  }
  try {
    rmdirSync(holding);
    return ok(true);
  } catch (cause: unknown) {
    return err(FreeDiskErrors.applyFailed({ cause, path: holding }));
  }
}

/**
 * Move an application bundle into the Trash only when it is still the object the plan read, putting a different
 * object back at its own name when that name is still free, and otherwise leaving it in the Trash, named.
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
