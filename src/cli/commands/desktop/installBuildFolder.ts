/**
 * What becomes of a build's own folder once its swap into the Applications folder is over: deleted whatever the
 * swap did, or, when a live call refused the swap before anything installed moved, kept in the stage so the next
 * Update the owner presses installs it without building again. The Applications side is `installSwap.ts`.
 */
import { err, ok, type Result } from "#lib/result.js";
import { type DesktopInstallError, DesktopInstallErrors } from "../../../desktop/errors.js";
import { attempt } from "./installProcess.js";
import type { InstallSeams } from "./installSeams.js";

/** What one build and swap produced. */
export interface BuiltAndSwapped {
  readonly line: string;
  readonly backup: string | undefined;
  readonly resetFor: string | undefined;
}

/**
 * What the swap left for the steps after it: the previous app's backup, the lines still to print, and the new
 * build's requirement when macOS's grants are owed a clear before it opens.
 */
export interface Swapped {
  readonly backup: string | undefined;
  readonly pending: readonly string[];
  readonly resetFor: string | undefined;
}

/** Where a signed build goes when a call refuses its swap: the stage's ready folder, and the commit it is a build of. */
export interface KeepOnCall {
  readonly folder: string;
  /** Where a build already in the keep folder waits while the new one moves in, put back if that move fails. */
  readonly aside: string;
  /** The short sha the refusal names as kept. */
  readonly staged: string;
}

/**
 * Move a build a live call refused into the stage, replacing whatever stood there, so the next Update the owner
 * presses takes it through `takeStage`'s checks rather than building it again. A build already there is moved aside
 * first rather than deleted, and put back when the new one will not move in, so a failed keep costs nothing that was
 * staged. Only a put-back that fails too leaves it aside, where the next prebuild's sweep deletes it.
 *
 * @returns true once the whole folder stands at the keep folder, false when it could not be put there
 */
function keepBuild({ seams, folder, keep }: { seams: InstallSeams; folder: string; keep: KeepOnCall }): boolean {
  const occupied = attempt({
    act: () => {
      if (!seams.exists({ path: keep.folder })) {
        return false;
      }
      seams.move({ from: keep.folder, to: keep.aside });
      return true;
    },
    what: `could not set aside the build at ${keep.folder}`,
  });
  if (occupied.isErr()) {
    return false;
  }
  const moved = attempt({
    act: () => {
      seams.move({ from: folder, to: keep.folder });
    },
    what: `could not keep the build at ${keep.folder}`,
  });
  if (moved.isErr()) {
    if (occupied.value) {
      const back = attempt({
        act: () => {
          seams.move({ from: keep.aside, to: keep.folder });
        },
        what: `could not put the staged build back at ${keep.folder}`,
      });
      if (back.isErr()) {
        seams.out({ line: `cleanup: ${back.error.message}` });
      }
    }
    return false;
  }
  if (occupied.value) {
    const cleared = attempt({
      act: () => {
        seams.remove({ path: keep.aside });
      },
      what: `could not delete the replaced build at ${keep.aside}`,
    });
    if (cleared.isErr()) {
      seams.out({ line: `cleanup: ${cleared.error.message}` });
    }
  }
  return true;
}

/**
 * Swap in what `swap` produces from `folder`, then delete the folder — unless a live call refused the swap and
 * `keep` names where a signed build waits, when the folder is moved there instead and the refusal says so. Every
 * CALL_LIVE a `swap` returns comes from `swapIn`'s quit, BEFORE anything installed is moved, so a kept build is one
 * nothing installed; a callback that could return it after mutating the install must not pass `keep`. A failure to
 * keep it falls back to the delete. A failure to delete it is reported, never thrown past the rollback: before the
 * swap it is printed at once, after it handed on to be printed with the swap's own line inside the guarded steps,
 * since printing can throw too.
 *
 * @param seams every effect on this machine
 * @param folder the build's own folder — a fresh build's temporary one, or the claimed stage
 * @param keep where a call-refused build is kept, or `undefined` to delete it whatever happened
 * @param swap the swap itself, run before the folder is deleted
 * @returns the swap's backup and lines still to print, or the step that stopped it
 */
export async function swapThenDelete({
  seams,
  folder,
  keep,
  swap,
}: {
  seams: InstallSeams;
  folder: string;
  keep: KeepOnCall | undefined;
  swap: () => Promise<Result<BuiltAndSwapped, DesktopInstallError>>;
}): Promise<Result<Swapped, DesktopInstallError>> {
  const pending: string[] = [];
  let swapped: Result<BuiltAndSwapped, DesktopInstallError> | undefined;
  let kept: DesktopInstallError | undefined;
  try {
    swapped = await swap();
  } finally {
    let refused: DesktopInstallError | undefined;
    if (swapped?.isErr()) {
      refused = swapped.error;
    }
    if (refused?.code === "CALL_LIVE" && keep !== undefined && keepBuild({ folder, keep, seams })) {
      kept = DesktopInstallErrors.callLive({ calls: refused.calls, staged: keep.staged });
    } else {
      const cleaned = attempt({
        act: () => {
          seams.remove({ path: folder });
        },
        what: `could not delete the build folder at ${folder}`,
      });
      if (cleaned.isErr()) {
        pending.push(`cleanup: ${cleaned.error.message}`);
      }
    }
  }
  if (kept !== undefined) {
    return err(kept);
  }
  if (swapped.isErr()) {
    for (const line of pending) {
      seams.out({ line });
    }
    return err(swapped.error);
  }
  return ok({
    backup: swapped.value.backup,
    pending: [swapped.value.line, ...pending],
    resetFor: swapped.value.resetFor,
  });
}
