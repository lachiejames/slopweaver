/**
 * `desktop install` from a session the desktop app hosts: hand the whole install to a process outside the caller's
 * process group, print where its output goes, and return.
 *
 * MEASURED: an app-hosted seat ran the install, which built and signed the new app and then exited 137
 * with no `quit:`, `installed:` or `opened:` line. The swap asks the running app to quit (`installProcess.ts`
 * `quitRunning`), and on quit the app ends every hosted session's process group, SIGTERM then SIGKILL after five
 * seconds (`desktop/src/sessionProcessGroup.ts`). The installer was in that seat's group, so it died before the swap
 * and before the reopen, leaving the old build installed and the app closed — with it the supervisor chair, for
 * about 14.5 hours. The app's own Update never had this defect: it launches `desktop update` detached.
 *
 * Three properties are the design:
 *
 * - **The live-call refusal reaches the caller.** It runs here, before anything is launched, so a refused install
 *   says so in the seat that asked rather than only in a log. The child checks again, for a call begun since.
 * - **Only the child takes the install lock.** Nothing here touches it; the child runs the ordinary install, so two
 *   handed-off installs still take turns exactly as two direct ones do.
 * - **The child never detaches again.** It runs with the app's session key removed, so it always decides to run
 *   where it is (`desktopInstallExecution`), with `SLOPWEAVER_CLI_DIR` pinned to the tree whose code is running, so
 *   the launcher cannot pick another one's code from an inherited plugin root, and from the checkout the caller stands
 *   in, which is the one an install builds.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { launchDetachedProcess } from "#lib/detachedProcess.js";
import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";
import { type DesktopInstallError, DesktopInstallErrors } from "../../../desktop/errors.js";
import { desktopInstallExecution, desktopInstallLogPath } from "../../../desktop/installPlan.js";
import { runningCheckoutRoot } from "../../../lib/gitRepo.js";
import { installedTreeRoot } from "../../../lib/pluginRoot.js";
import { APP_SESSION_ID_ENV } from "../../../sessionHarness/appProtocol.js";
import { APP_SUPPORT } from "./installProcess.js";
import { machineSeams } from "./installSeams.js";
import { refuseDuringCall } from "./installStamp.js";

/** The variable `bin/slopweaver` reads to run one checkout's code whatever plugin root the caller inherited. */
const CLI_DIR_ENV = "SLOPWEAVER_CLI_DIR";

/** Every effect the hand-off has: none of them builds, swaps, quits or takes a lock. */
export interface DesktopInstallDetachSeams {
  /** Refuse while a voice call is live, exactly as the install itself does. */
  readonly refuseDuringCall: (at: { home: string }) => Result<void, DesktopInstallError>;
  /** Create a folder and its parents; one already there is not a failure. */
  readonly makeDirectory: (target: { path: string }) => Result<void, DesktopInstallError>;
  /** Start `argv` outside this process group with its output in `logPath`, returning once it is started. */
  readonly launch: (launch: {
    argv: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string | undefined>>;
    logPath: string;
  }) => Result<void, DesktopInstallError>;
  /** The clock, an ISO instant, naming the log. */
  readonly nowIso: () => string;
  /** A value unique to this process, naming the log. */
  readonly nonce: string;
  /** The checkout the caller stands in, whose `desktop/` the install builds; the child runs from it. */
  readonly runningRoot: () => string;
  /** The tree whose code is running this verb, found from the module rather than the working directory. */
  readonly codeRoot: () => string;
  /** The app's own folder, whose `updates/` holds the app's update logs. */
  readonly appSupport: string;
}

/**
 * The child's environment: the caller's, without the app's session key and with the running code's tree pinned as
 * the code to run. The input is never changed.
 *
 * @param env the caller's environment
 * @param codeRoot the tree whose code is running this verb, and whose launcher the child runs
 * @returns a fresh environment for the detached install
 */
export function detachedDesktopInstallEnvironment({
  env,
  codeRoot,
}: {
  env: Readonly<Record<string, string | undefined>>;
  codeRoot: string;
}): Record<string, string | undefined> {
  const child: Record<string, string | undefined> = { ...env, [CLI_DIR_ENV]: codeRoot };
  delete child[APP_SESSION_ID_ENV];
  return child;
}

/**
 * Refuse a live call here, then start `<code root>/bin/slopweaver desktop install --home <home>` outside this
 * process group, from the checkout the caller stands in, its output in a fresh log beside the app's update logs.
 *
 * @param env the caller's environment, which the child inherits less the app's session key
 * @param home the state home the caller resolved, passed to the child explicitly so both read the same one
 * @param seams every effect of the hand-off
 * @returns the log the child writes, or why no child was started
 */
export function detachDesktopInstall({
  env,
  home,
  seams,
}: {
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  seams: DesktopInstallDetachSeams;
}): Result<{ readonly logPath: string }, DesktopInstallError> {
  const calm = seams.refuseDuringCall({ home });
  if (calm.isErr()) {
    return err(calm.error);
  }
  const logPath = desktopInstallLogPath({
    appSupport: seams.appSupport,
    nonce: seams.nonce,
    startedIso: seams.nowIso(),
  });
  const folder = seams.makeDirectory({ path: dirname(logPath) });
  if (folder.isErr()) {
    return err(folder.error);
  }
  // Two roots, and they need not be one checkout: `bin/slopweaver` runs the code `SLOPWEAVER_CLI_DIR` or the host's
  // plugin root names, while the install builds the checkout the caller stands in. The child runs the CODE root's
  // launcher, pinned to it, from the STANDING checkout, so it runs the same code and builds the same `desktop/` as an
  // install run in place would.
  const codeRoot = seams.codeRoot();
  const launched = seams.launch({
    argv: [join(codeRoot, "bin", "slopweaver"), "desktop", "install", "--home", home],
    cwd: seams.runningRoot(),
    env: detachedDesktopInstallEnvironment({ codeRoot, env }),
    logPath,
  });
  if (launched.isErr()) {
    return err(launched.error);
  }
  return ok({ logPath });
}

/**
 * The hand-off's seams over this machine: the install's own call check, `mkdirSync`, the real clock and the shared
 * detached launch.
 *
 * @returns the seams `desktop install` hands off with
 */
export function machineDesktopInstallDetachSeams(): DesktopInstallDetachSeams {
  const install = machineSeams();
  return {
    appSupport: APP_SUPPORT,
    launch: ({ argv, cwd, env, logPath }) => {
      const failed = ({ detail }: { detail: string }): DesktopInstallError =>
        DesktopInstallErrors.detachedLaunchFailed({ detail, logPath });
      return launchDetachedProcess({
        argv,
        claimPath: undefined,
        cwd,
        env,
        errors: {
          commandNotAbsolute: ({ command }) => failed({ detail: `the launcher is not an absolute path: ${command}` }),
          commandNotExecutable: ({ command }) =>
            failed({ detail: `the launcher is not an executable file: ${command}` }),
          launchFailed: failed,
        },
        logPath,
        shellName: "slopweaver-desktop-install",
      });
    },
    makeDirectory: ({ path }) => {
      try {
        mkdirSync(path, { recursive: true });
        return ok(undefined);
      } catch (cause: unknown) {
        return err(
          DesktopInstallErrors.detachedLaunchFailed({
            detail: `could not make ${path}: ${errorMessage({ error: cause })}`,
            logPath: path,
          }),
        );
      }
    },
    nonce: install.nonce,
    nowIso: () => new Date().toISOString(),
    refuseDuringCall: ({ home }) => refuseDuringCall({ home, seams: install }),
    runningRoot: runningCheckoutRoot,
    codeRoot: () => installedTreeRoot({ importMetaUrl: import.meta.url }),
  };
}

/**
 * The hand-off on this machine's own seams: the `detach` action `desktop install` runs.
 *
 * @param env the caller's environment
 * @param home the state home the caller resolved
 * @returns the log the child writes, or why no child was started
 */
export function detachOnThisMachine({
  env,
  home,
}: {
  env: Readonly<Record<string, string | undefined>>;
  home: string;
}): Result<{ readonly logPath: string }, DesktopInstallError> {
  return detachDesktopInstall({ env, home, seams: machineDesktopInstallDetachSeams() });
}

/** What `desktop install` did: installed here, or handed the install to a detached child writing `logPath`. */
export type DesktopInstallOutcome =
  { readonly kind: "detached"; readonly logPath: string } | { readonly kind: "installed" };

/** The two ways an install can run, injected so a test can see which one a caller's environment picks. */
export interface DesktopInstallActions {
  readonly detach: (handoff: {
    env: Readonly<Record<string, string | undefined>>;
    home: string;
  }) => Result<{ readonly logPath: string }, DesktopInstallError>;
  readonly install: (at: { home: string }) => Promise<Result<void, DesktopInstallError>>;
}

/**
 * Run the install here, or — from a session the desktop app hosts, whose process group the app ends on the very
 * quit the swap asks of it — hand it to a detached child. Exactly one action runs.
 *
 * @param env the caller's environment, which alone decides where the install runs
 * @param home the state home the install reads
 * @param actions the two ways to run it
 * @returns which way it ran, or the step that stopped it
 */
export async function executeDesktopInstall({
  env,
  home,
  actions,
}: {
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  actions: DesktopInstallActions;
}): Promise<Result<DesktopInstallOutcome, DesktopInstallError>> {
  if (desktopInstallExecution({ env }) === "detach") {
    return actions.detach({ env, home }).map(({ logPath }) => ({ kind: "detached", logPath }) as const);
  }
  const done = await actions.install({ home });
  return done.map(() => ({ kind: "installed" }) as const);
}

/**
 * The line a detached hand-off prints: where the install's output goes, and that this line is not the install.
 *
 * @param logPath the detached install's log
 * @returns the line, naming the log
 */
export function detachedInstallLine({ logPath }: { logPath: string }): string {
  return (
    "detached: the install continues outside this app-hosted session, which the app ends when the install quits it; " +
    `it is done when this log reaches "installed:" and "opened:" — output: ${logPath}`
  );
}
