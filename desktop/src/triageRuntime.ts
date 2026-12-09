/**
 * Where the shell and the floating notes meet over rapid triage: the home's runtime directory, never the home. The CLI
 * names it in `src/stateRuntime.ts` (`homeRuntimeDir`, `handRuntimePaths`); the shell is its own project and cannot
 * import that, so this restates the same inputs and the same checks, and `desktop/__tests__/unit/triageClock.test.ts`
 * holds the two to byte-equal paths for a direct and a symlinked home.
 *
 * - **The root** is `slopweaver-<uid>` under `SLOPWEAVER_RUNTIME_ROOT` when it is set and not empty, else `/tmp`, made
 *   `0700` when absent and refused when it is a link, not a directory, not this user's, or open to anyone else.
 * - **The home key** is the first 32 hex characters of the SHA-256 of the home's real path, so two spellings of one home
 *   share one directory, and a home with no real path is refused rather than hashed as the string that arrived.
 * - **A root inside the home is refused**: it would put the home's process-lifetime files back in it.
 *
 * A refusal is the caller's to show (`triageShell.ts` turns the notes' triage buttons off and says why in the menu);
 * nothing here falls back to the home.
 */
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { err, ok, type Result } from "neverthrow";

import { shellHomeOf } from "./pageReveal";

/** The variable the CLI's test lanes set to keep runtime directories in their own sandbox (`src/stateRuntime.ts`). */
const RUNTIME_ROOT_VAR = "SLOPWEAVER_RUNTIME_ROOT";

/** Owner-only, as every directory here is. */
const DIRECTORY_MODE = 0o700;

/** The triage files: the state the notes read, and the inbox their presses land in. */
export interface TriagePaths {
  readonly dir: string;
  readonly state: string;
  readonly commands: string;
}

/**
 * The key one home's runtime directory is named by — `src/stateRuntime.ts` `homeKeyOf`, restated.
 *
 * @param realHome the home's real path
 * @returns the first 32 hex characters of its SHA-256
 */
export function triageHomeKeyOf({ realHome }: { realHome: string }): string {
  return createHash("sha256").update(realHome, "utf8").digest("hex").slice(0, 32);
}

/**
 * A thrown cause as one line.
 *
 * @returns the error's message, or the value as a string
 */
function causeText({ cause }: { cause: unknown }): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Whether a path is an outer directory or anything under it — `src/stateRuntime.ts` `isWithin`, restated. Measured
 * by `relative`, never a prefix, so a home of `/` contains everything.
 *
 * @param outer the containing directory's real path
 * @param path the real path judged
 * @returns true when `path` is `outer` or below it
 */
function isWithin({ outer, path }: { outer: string; path: string }): boolean {
  const fromOuter = relative(outer, path);
  return fromOuter === "" || (!fromOuter.startsWith("..") && !isAbsolute(fromOuter));
}

/**
 * The real path a directory would have once made — `src/stateRuntime.ts` `plannedRealPath`, restated: its nearest
 * existing ancestor resolved through every link, with the missing tail appended. Nothing is created.
 *
 * @param path the directory, absent or present
 * @returns its real path as it would be
 */
function plannedRealPath({ path }: { path: string }): string {
  const missing: string[] = [];
  let probe = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(probe), ...missing.toReversed());
    } catch {
      const up = dirname(probe);
      if (up === probe) {
        return resolve(path);
      }
      missing.push(basename(probe));
      probe = up;
    }
  }
}

/**
 * This user's own `slopweaver-<uid>` directory, made `0700` when absent and refused when it cannot be trusted.
 *
 * @param parent the directory it sits in
 * @param uid this process's user id
 * @returns the directory, or why it cannot be trusted
 */
function userRuntimeRoot({ parent, uid }: { parent: string; uid: number }): Result<string, string> {
  const root = join(parent, `slopweaver-${String(uid)}`);
  try {
    mkdirSync(root, { mode: DIRECTORY_MODE, recursive: true });
    const stats = lstatSync(root);
    if (!stats.isDirectory()) {
      return err(`${root} is not a directory`);
    }
    if (stats.uid !== uid) {
      return err(`${root} belongs to user ${String(stats.uid)}, not ${String(uid)}`);
    }
    if ((stats.mode & 0o077) !== 0) {
      return err(`${root} is open to other users (mode ${(stats.mode & 0o777).toString(8)})`);
    }
  } catch (cause) {
    return err(`${root}: ${causeText({ cause })}`);
  }
  return ok(root);
}

/**
 * One home's runtime directory, made owner-only when absent — `src/stateRuntime.ts` `homeRuntimeDir`, restated.
 *
 * @param home the Slopweaver home, as spelled
 * @param runtimeRoot the `SLOPWEAVER_RUNTIME_ROOT` value, as set
 * @param uid this process's user id, `undefined` on a platform with none
 * @returns `<root>/slopweaver-<uid>/<home key>`, or why it could not be made or trusted
 */
function homeRuntimeDir({
  home,
  runtimeRoot,
  uid,
}: {
  home: string;
  runtimeRoot: string | undefined;
  uid: number | undefined;
}): Result<string, string> {
  let real: string;
  try {
    real = realpathSync(home);
  } catch (cause) {
    return err(`the home ${home} has no real path: ${causeText({ cause })}`);
  }
  if (uid === undefined) {
    return err("this platform has no user id to key it by");
  }
  const parent = runtimeRoot !== undefined && runtimeRoot !== "" ? runtimeRoot : "/tmp";
  // Judged BEFORE the root is made, so a refusal never follows a directory already written into the home.
  if (isWithin({ outer: real, path: plannedRealPath({ path: parent }) })) {
    return err(`${parent} is inside the home ${real}`);
  }
  const root = userRuntimeRoot({ parent, uid });
  if (root.isErr()) {
    return err(root.error);
  }
  // Judged again on what now exists, so a link planted at the root is caught too.
  if (isWithin({ outer: real, path: realpathSync(root.value) })) {
    return err(`${root.value} is inside the home ${real}`);
  }
  const directory = join(root.value, triageHomeKeyOf({ realHome: real }));
  try {
    mkdirSync(directory, { mode: DIRECTORY_MODE, recursive: true });
    if (!lstatSync(directory).isDirectory()) {
      return err(`${directory} is not a directory`);
    }
    chmodSync(directory, DIRECTORY_MODE);
  } catch (cause) {
    return err(`${directory}: ${causeText({ cause })}`);
  }
  return ok(directory);
}

/**
 * The triage files for the home the console reads: `<runtime>/hand/triage/state.json` and
 * `<runtime>/hand/triage/commands`, the same two `src/stateRuntime.ts` `handRuntimePaths` names.
 *
 * @param envHome the shell's `SLOPWEAVER_HOME`, as set
 * @param userHome the owner's own home directory
 * @param runtimeRoot the shell's `SLOPWEAVER_RUNTIME_ROOT`, as set
 * @param uid this process's user id, `undefined` on a platform with none
 * @returns the paths, or why the runtime directory is unavailable
 */
export function triagePathsOf({
  envHome,
  userHome,
  runtimeRoot,
  uid,
}: {
  envHome: string | undefined;
  userHome: string;
  runtimeRoot: string | undefined;
  uid: number | undefined;
}): Result<TriagePaths, string> {
  return homeRuntimeDir({ home: shellHomeOf({ envHome, userHome }), runtimeRoot, uid })
    .map((directory) => {
      const dir = join(directory, "hand", "triage");
      return { commands: join(dir, "commands"), dir, state: join(dir, "state.json") };
    })
    .mapErr((why) => `the runtime directory is unavailable: ${why}`);
}

/**
 * {@link triagePathsOf} over this process's own environment and user.
 *
 * @param userHome the owner's own home directory
 * @returns the paths, or why the runtime directory is unavailable
 */
export function shellTriagePaths({ userHome }: { userHome: string }): Result<TriagePaths, string> {
  return triagePathsOf({
    envHome: process.env["SLOPWEAVER_HOME"],
    runtimeRoot: process.env[RUNTIME_ROOT_VAR],
    uid: process.getuid?.(),
    userHome,
  });
}
