/**
 * How a Slopweaver verb starts another verb that must outlive it: one `/bin/sh`, run in a new session, that
 * backgrounds the command and exits at once. Its caller gets control back as soon as that shell has exited, and the
 * command it left running sits outside the caller's process group, so a harness that kills that group — a hook's
 * caller once the hook exits, the desktop app ending a hosted seat's group on quit — cannot take it along.
 *
 * ## Why a shell `&`, and why that is not a headless anything
 *
 * `no-headless` bans the async `node:child_process` API repo-wide, so the launch is a `spawnSync` of `/bin/sh`,
 * which backgrounds the command and exits at once. The command is a Slopweaver verb, never a model (rule 2 bans a
 * headless MODEL), and it reparents to PID 1 the instant that shell exits — exactly what any `&` from an agent tool
 * call does already (measured in `../cli/commands/turn/tickerOwner.ts`). Every interpolated value reaches the shell
 * as a positional argument, never as source text.
 *
 * The module owns no error union: each caller hands in the factories of its own domain's union, so a prune and a
 * desktop install each report a failed launch in their own words (`.claude/rules/error-handling.md`).
 */
import { type SpawnSyncOptions, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";

import { err, ok, type Result } from "./result.js";

/** How long the launching shell may take to background the command and exit — milliseconds, or it is broken. */
const LAUNCH_TIMEOUT_MS = 5_000;

/**
 * The one shell program the launch runs: `$1` is the log, `$2` a claim path (empty for none), the rest the argv to
 * background. Fixed text, so nothing a caller passes is ever parsed as shell, and every command word in it is an
 * absolute path or a reserved word, so no function imported from the environment can stand in for one.
 *
 * - The log is opened ONCE, by the FOREGROUND shell, onto descriptor 3 of a brace group whose only content is the
 *   backgrounded job, so the job inherits the open descriptor and never touches the log's path. A `>>"$log"` inside
 *   the job would open it by path in the forked child at some instant after the launch had answered, so a caller
 *   removing the log's directory then could have the child recreate the log under that removal: 12 and 24 of 300
 *   launch-then-remove iterations failed ENOTEMPTY that way, each directory left holding exactly `log`. Reproduce
 *   with that by-path redirect restored:
 *   `yarn vitest run --config config/vitest/subprocess.ts src/__tests__/subprocess/worktree/pruneTriggerDetach.test.ts -t "removable the instant"`.
 * - A failed redirection on a compound command does not end a POSIX shell, so a log the shell cannot open falls
 *   through `||` to the same group on `/dev/null`, and the command still runs. Two shapes that look simpler are each
 *   wrong: `exec 3>>"$log"` is a special builtin, whose failed redirection ENDS the shell before the job is
 *   backgrounded (so does a probe ahead of it, once the log turns unwritable between the two opens), and
 *   `command exec` is shadowed on `/bin/sh` by an imported function — reproduce with
 *   `env 'BASH_FUNC_command%%=() { echo pwned; }' /bin/sh -c 'command /usr/bin/true'`, which prints `pwned`.
 * - The background job hands a claim BACK when the command never started. The foreground has answered by then, so
 *   the job is the only one that can see its own exec fail: 126 is a launcher it could not execute, 127 one that was
 *   not there — renamed away after the check, say. It deletes the claim by path, so the next caller claims again; a
 *   removal only ever unlinks, so it cannot recreate anything under a caller's removal. Any other exit is the
 *   command's own, and its claim stands. An empty claim path is skipped by `case`, a reserved word, never `[`.
 */
const BACKGROUND_SCRIPT = (() => {
  const handBack = 'case $marker in "") ;; *) /bin/rm -f -- "$marker" ;; esac';
  const job = `{ "$@" >&3 2>&3 </dev/null 3>&-; case $? in 126|127) ${handBack} ;; esac; } &`;
  return `log=$1; marker=$2; shift 2; { ${job} } 3>>"$log" || { ${job} } 3>/dev/null`;
})();

/** The three ways a launch can fail, each built by the calling domain's own factory. */
export interface DetachedProcessErrorFactories<E> {
  readonly commandNotAbsolute: (fault: { command: string }) => E;
  readonly commandNotExecutable: (fault: { command: string }) => E;
  readonly launchFailed: (fault: { detail: string }) => E;
}

/**
 * Whether `path` is a regular file this process may execute.
 *
 * @param path the command
 * @returns false for anything absent, unreadable, not a regular file, or without execute permission
 */
function executableFile({ path }: { path: string }): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Start `argv` in the background, outside the caller's process group, its output appended to `logPath`, and return
 * as soon as the launching shell has exited — never when the command has.
 *
 * @param argv the command, an absolute path to an executable file, and its arguments
 * @param cwd where it runs: a directory that outlives the caller, which the command would otherwise hold open
 * @param env the command's whole environment
 * @param logPath where its stdout and stderr go; its stdin is `/dev/null`
 * @param claimPath a file the background job deletes when the command could not be executed, or `undefined`
 * @param shellName the launching shell's `$0`, which `ps` shows for it
 * @param errors the calling domain's factories for a launch that failed
 * @returns nothing on a clean launch, or why the shell failed
 */
export function launchDetachedProcess<E>({
  argv,
  cwd,
  env,
  logPath,
  claimPath,
  shellName,
  errors,
}: {
  argv: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  logPath: string;
  claimPath: string | undefined;
  shellName: string;
  errors: DetachedProcessErrorFactories<E>;
}): Result<void, E> {
  // `"$@"` keeps every argument whole, but its FIRST word is still looked up as a builtin (`eval` parses the rest
  // as source) or as a function bash imported from a `BASH_FUNC_<name>%%` variable. A name containing a slash is
  // neither: the shell executes that file. So the command must be a path, never a bare name.
  const command = argv[0];
  if (command === undefined) {
    return err(errors.commandNotAbsolute({ command: "<no command>" }));
  }
  if (!command.startsWith("/")) {
    return err(errors.commandNotAbsolute({ command }));
  }
  // The exec happens in the BACKGROUND job, after the shell has answered success, so a command that cannot be
  // executed would read as launched while nothing ran. Checked here, where a refusal still reaches the caller.
  if (!executableFile({ path: command })) {
    return err(errors.commandNotExecutable({ command }));
  }
  let claim = "";
  if (claimPath !== undefined) {
    claim = claimPath;
  }
  const script = [BACKGROUND_SCRIPT, shellName, logPath, claim, ...argv];
  // A new session for the launching shell, so the job it backgrounds is outside the caller's process group.
  // `spawnSync` honours `detached` — Node hands it to libuv as `UV_PROCESS_DETACHED`, and
  // `subprocess/worktree/pruneTriggerDetach.test.ts` reads the child's own process group — but its options type
  // omits the field, so it is declared here rather than written into the literal the call checks.
  const options: SpawnSyncOptions & { detached: boolean } = {
    cwd,
    detached: true,
    env,
    stdio: "ignore",
    timeout: LAUNCH_TIMEOUT_MS,
  };
  const result = spawnSync("/bin/sh", ["-c", ...script], options);
  if (result.error !== undefined) {
    return err(errors.launchFailed({ detail: result.error.message }));
  }
  if (result.status !== 0) {
    return err(errors.launchFailed({ detail: `the launching shell exited ${String(result.status)}` }));
  }
  return ok(undefined);
}
