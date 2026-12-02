/**
 * The decisions `slopweaver desktop open` makes, as pure functions over what it read: which arguments it takes,
 * which running processes are the owner's installed app, whether one ping answer means the app serves sessions,
 * should be asked again or ends the wait, and the one line each outcome reads as. The effects live in
 * `cli/commands/desktop/openRun.ts`.
 */
import type { Result } from "#lib/result.js";
import type { AppHarnessResponse } from "../sessionHarness/appProtocol.js";
import type { AppTransportFailure } from "../sessionHarness/appSocketTransport.js";
import { E2E_SWITCH_ARG } from "./e2ePlan.js";
import { INSTALLED_BUNDLE, runningPids } from "./installPlan.js";

/**
 * How long a launch waits for the app to answer on its session socket. The install's own start-up envelope
 * (`REMEMBER_SECONDS`, `cli/commands/desktop/installProcess.ts`) is the same 45s.
 */
export const DESKTOP_OPEN_WAIT_MS = 45_000;

/** How long the wait pauses between two pings. */
export const DESKTOP_OPEN_POLL_MS = 500;

/** How long one ping may take, so a socket that accepts and never answers cannot spend the whole wait. */
export const DESKTOP_OPEN_PING_TIMEOUT_MS = 1_000;

/** Every flag `desktop open` takes, which `helpTruth` checks its usage against: none. */
export const DESKTOP_OPEN_FLAGS: readonly string[] = [];

/**
 * Parse the verb's arguments strictly, before anything is touched: nothing, or `--help`/`-h` alone.
 *
 * @param args the arguments after the verb
 * @returns whether help was asked for, or `undefined` when the arguments are not the verb's
 */
export function desktopOpenArgs({ args }: { args: readonly string[] }): { readonly help: boolean } | undefined {
  if (args.length === 0) {
    return { help: false };
  }
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    return { help: true };
  }
  return undefined;
}

/** Whether a `ps` line carries the test-instance switch as one of its own arguments. */
function carriesE2eSwitch({ line }: { line: string }): boolean {
  return line.split(/\s+/u).some((word) => word === E2E_SWITCH_ARG || word.startsWith(`${E2E_SWITCH_ARG}=`));
}

/**
 * The pids of the owner's copy of the installed app: its main process run from {@link INSTALLED_BUNDLE} itself,
 * never a build folder's copy, a process that only names the bundle as an argument, or a `desktop e2e` test instance
 * of the same bundle, which carries the test switch.
 *
 * @param ps what `ps -axo pid=,command=` printed
 * @returns the pids, in the order listed
 */
export function installedOwnerAppPids({ ps }: { ps: string }): readonly number[] {
  const owned = ps
    .split("\n")
    .filter((line) => !carriesE2eSwitch({ line }))
    .join("\n");
  return runningPids({ bundle: INSTALLED_BUNDLE, ps: owned });
}

/** What one ping answer means for the wait. */
export type PingVerdict =
  /** `appPid` is whichever copy holds the per-user socket; {@link attributeServing} checks it is the installed app. */
  | { readonly kind: "serving"; readonly appPid: number }
  | { readonly kind: "retry"; readonly message: string }
  | { readonly kind: "stop"; readonly message: string };

/**
 * Judge one ping answer. Every unreachable cause is worth asking again, because an app still starting looks
 * unreachable, bar two that waiting never changes: no user id, and another protocol version. Those two, a refusal, and
 * an answer this checkout cannot read all end the wait with the transport's own words.
 *
 * @param answer what the transport returned for `{ kind: "ping" }`
 * @returns serving with the pid that answered, ask again, or stop, each failure carrying the message to print
 */
export function pingVerdict({ answer }: { answer: Result<AppHarnessResponse, AppTransportFailure> }): PingVerdict {
  if (answer.isOk()) {
    if (answer.value.kind === "pong") {
      return { appPid: answer.value.appPid, kind: "serving" };
    }
    return { kind: "stop", message: `the desktop app answered ping with ${answer.value.kind}, not pong` };
  }
  const failure = answer.error;
  const settled = failure.kind !== "unreachable" || ["NO_UID", "PROTOCOL_MISMATCH"].includes(failure.causeCode);
  if (settled) {
    return { kind: "stop", message: failure.message };
  }
  return { kind: "retry", message: failure.message };
}

/**
 * Hold a `serving` verdict to the installed app. The session socket is one per user, so a development or build-folder
 * copy started first can hold it while the installed bundle runs beside it unable to bind; a `pong` from that copy
 * says nothing about the installed app, so it ends as not serving and names the pid that answered.
 *
 * @param verdict what the last ping meant
 * @param installedPids the owner's installed-app pids, read after that ping answered
 * @returns the verdict unchanged, unless it is a pong from a pid outside `installedPids`
 */
export function attributeServing({
  verdict,
  installedPids,
}: {
  verdict: PingVerdict;
  installedPids: readonly number[];
}): PingVerdict {
  if (verdict.kind !== "serving" || installedPids.includes(verdict.appPid)) {
    return verdict;
  }
  return {
    kind: "stop",
    message: `the session socket is answered by pid ${String(verdict.appPid)}, which is not ${INSTALLED_BUNDLE}`,
  };
}

/**
 * How one `desktop open` ended. A `-serving` outcome means the session socket answered `pong` from `appPid`, a pid
 * {@link attributeServing} held to the installed app.
 */
export type DesktopOpenOutcome =
  | { readonly kind: "not-installed" }
  | { readonly kind: "inspection-failed"; readonly message: string }
  | { readonly kind: "already-running-serving"; readonly appPid: number }
  | { readonly kind: "already-running-not-serving"; readonly message: string }
  | { readonly kind: "open-failed"; readonly message: string }
  | { readonly kind: "launched-serving"; readonly appPid: number }
  | { readonly kind: "launched-not-serving"; readonly message: string };

/**
 * The one line an outcome reads as.
 *
 * @param outcome how the run ended
 * @returns the line to print
 */
export function renderDesktopOpenOutcome({ outcome }: { outcome: DesktopOpenOutcome }): string {
  const prefix = "desktop open:";
  switch (outcome.kind) {
    case "not-installed":
      return `${prefix} ${INSTALLED_BUNDLE} is not installed, so nothing was opened`;
    case "inspection-failed":
      return `${prefix} could not read which processes are running, so nothing was opened — ${outcome.message}`;
    case "already-running-serving":
      return `${prefix} ${INSTALLED_BUNDLE} is already running and serving sessions (pid ${String(outcome.appPid)}); it was left alone`;
    case "already-running-not-serving":
      return `${prefix} ${INSTALLED_BUNDLE} is already running and was left alone, but ${outcome.message}`;
    case "open-failed":
      return `${prefix} could not open ${INSTALLED_BUNDLE} — ${outcome.message}`;
    case "launched-serving":
      return `${prefix} opened ${INSTALLED_BUNDLE}; it is serving sessions (pid ${String(outcome.appPid)})`;
    case "launched-not-serving":
      return `${prefix} opened ${INSTALLED_BUNDLE}, but ${outcome.message}`;
    default: {
      const unhandled: never = outcome;
      return unhandled;
    }
  }
}
