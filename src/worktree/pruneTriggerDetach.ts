/**
 * How the unasked prune is started without its caller waiting — the shared detached launch
 * (`#lib/detachedProcess.js`) under the prune's own errors and window marker — the log it writes to, and the
 * failures a trigger can answer. The claim that decides WHETHER to launch is `./pruneTriggerLaunch.ts`.
 *
 * The prune's death is noticed rather than prevented, which is the property this repository asks of such a
 * process: the apply holds `worktree-prune-apply` with a lease, and a dead holder's lock is taken over at once.
 */
import { closeSync, constants, fstatSync, openSync, renameSync, statSync } from "node:fs";

import { descriptorNeedsSeparator } from "#lib/appendSeparator.js";
import { launchDetachedProcess } from "#lib/detachedProcess.js";
import { errorMessage } from "#lib/errorMessage.js";
import type { Result } from "#lib/result.js";
import { writeAll } from "#lib/writeAtomic.js";

/** The log is renamed aside past this size, so a launch an hour cannot grow it without bound. */
const LOG_ROTATE_BYTES = 8 * 1024 * 1024;

/** A trigger that could not launch. */
export type PruneTriggerError =
  | { readonly code: "COMMAND_NOT_ABSOLUTE"; readonly message: string }
  | { readonly code: "COMMAND_NOT_EXECUTABLE"; readonly message: string }
  | { readonly code: "MARKER_UNWRITABLE"; readonly message: string }
  | { readonly code: "LAUNCH_FAILED"; readonly message: string };

/** Factories for {@link PruneTriggerError}. */
export const PruneTriggerErrors = {
  commandNotAbsolute: ({ command }: { command: string }): PruneTriggerError => ({
    code: "COMMAND_NOT_ABSOLUTE",
    message: `the unasked worktree prune runs only an absolute path, never a name the shell resolves: "${command}"`,
  }),
  commandNotExecutable: ({ command }: { command: string }): PruneTriggerError => ({
    code: "COMMAND_NOT_EXECUTABLE",
    message: `the unasked worktree prune's launcher is not an executable file: "${command}"`,
  }),
  launchFailed: ({ detail }: { detail: string }): PruneTriggerError => ({
    code: "LAUNCH_FAILED",
    message: `the unasked worktree prune could not be started: ${detail}`,
  }),
  markerUnwritable: ({ dir, cause }: { dir: string; cause: unknown }): PruneTriggerError => ({
    code: "MARKER_UNWRITABLE",
    message: `the prune trigger could not claim a marker in ${dir}: ${errorMessage({ error: cause })}`,
  }),
} as const;

/**
 * Where the launched verb's output goes: the log, unless something other than a regular file stands at that
 * path. The backgrounded child's `>>` would fail there before the verb ever ran, and the launching shell —
 * already exited — could not say so, leaving a claimed window with no prune in it.
 *
 * @param logPath the log the output belongs in
 * @returns that path when it is a regular file or absent, else `/dev/null`
 */
export function launchLogPath({ logPath }: { logPath: string }): string {
  try {
    const stat = statSync(logPath, { throwIfNoEntry: false });
    return stat === undefined || stat.isFile() ? logPath : "/dev/null";
  } catch {
    return "/dev/null";
  }
}

/**
 * Append one heading line to the log, renaming a full log aside first. A log that cannot be written costs the
 * heading, never the launch.
 *
 * @param line the heading, without its newline
 * @param logPath where the heading is appended; anything there but a regular file is left unwritten
 */
export function noteLaunch({ line, logPath }: { line: string; logPath: string }): void {
  try {
    const size = statSync(logPath, { throwIfNoEntry: false })?.size;
    if (size !== undefined && size > LOG_ROTATE_BYTES) {
      renameSync(logPath, `${logPath}.1`);
    }
    // Opened non-blocking and written only when it is a regular file: a FIFO with no reader at this path
    // would otherwise hold the capacity read or the hook forever, past any catch. The tail is probed
    // on the file this descriptor holds: the verb's own output may end mid-line, and the heading must not fuse onto it.
    const fd = openSync(logPath, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NONBLOCK);
    try {
      if (fstatSync(fd).isFile()) {
        const lead = descriptorNeedsSeparator({ fd, path: logPath }) ? "\n" : "";
        writeAll({ handle: fd, text: `${lead}${line}\n` });
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // The launch is what matters; the ledgers the verb itself writes still record it.
  }
}

/**
 * Start `argv` in the background, its output appended to `logPath`, and return as soon as the launching shell
 * has exited — never when the command has.
 *
 * @param argv the command and its arguments
 * @param cwd where it runs — the state home in production, never the caller's worktree, which a process that
 *   outlives the caller would otherwise hold open as its working directory
 * @param env the child's environment
 * @param logPath where its stdout and stderr go; its stdin is `/dev/null`
 * @param markerPath the window's marker, deleted by the background job when the command could not be executed
 * @returns nothing on a clean launch, or why the shell failed
 */
export function launchDetached({
  argv,
  cwd,
  env,
  logPath,
  markerPath,
}: {
  argv: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  logPath: string;
  markerPath: string;
}): Result<void, PruneTriggerError> {
  // Outside the caller's process group, so a harness that kills that group once the hook exits cannot take the
  // prune with it; a command that could not be executed hands the window back by deleting its marker.
  return launchDetachedProcess({
    argv,
    claimPath: markerPath,
    cwd,
    env,
    errors: PruneTriggerErrors,
    logPath,
    shellName: "slopweaver-auto-prune",
  });
}
