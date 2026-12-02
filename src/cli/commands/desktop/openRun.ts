/**
 * `slopweaver desktop open` — open the INSTALLED desktop app and say whether it serves sessions, so a seat or the
 * chair can bring up the app harness without installing, building or updating anything.
 *
 * It launches `/Applications/Slopweaver.app` only: never a build folder, never `--checkout` (the install already
 * saved the app's checkout), never a quit, and never a copy brought forward — an owner's copy already running is left
 * alone and only pinged, and the launch is `open -g`, so even one that started between the read and the launch stays
 * where it is. The decisions are pure in `../../../desktop/openPlan.ts`; every effect goes through
 * {@link DesktopOpenPort}, whose programs run through the install's own seams with the seat's environment stripped.
 */
import { logger } from "#lib/logger.js";
import type { Result } from "#lib/result.js";
import type { DesktopInstallError } from "../../../desktop/errors.js";
import { INSTALLED_BUNDLE } from "../../../desktop/installPlan.js";
import {
  attributeServing,
  DESKTOP_OPEN_PING_TIMEOUT_MS,
  DESKTOP_OPEN_POLL_MS,
  DESKTOP_OPEN_WAIT_MS,
  type DesktopOpenOutcome,
  desktopOpenArgs,
  installedOwnerAppPids,
  type PingVerdict,
  pingVerdict,
  renderDesktopOpenOutcome,
} from "../../../desktop/openPlan.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { DESKTOP_OPEN_USAGE } from "./desktopUsage.js";
import { machineSeams, type ProgramCall } from "./installSeams.js";

/** argv[0..3] are node, the script, the noun and the verb. */
const VERB_ARG_OFFSET = 4;

/** The process listing `installedOwnerAppPids` reads: every process, its pid and full command line. */
const PS = "/bin/ps";
const PS_ARGS: readonly string[] = ["-axo", "pid=,command="];

/** Every effect `desktop open` has on this machine, injected so a test runs it over a fake one. */
export interface DesktopOpenPort {
  readonly exists: (target: { path: string }) => boolean;
  /** Run a program to completion: its stdout, or why it failed. */
  readonly run: (call: ProgramCall) => Result<string, DesktopInstallError>;
  readonly pause: (wait: { ms: number }) => Promise<void>;
  /** The clock, epoch milliseconds, which bounds the wait for the socket. */
  readonly nowMs: () => number;
  /** One request to the app over its session socket. */
  readonly transport: AppTransport;
  readonly out: (print: { line: string }) => void;
  readonly error: (print: { line: string }) => void;
}

/** One ping, its timeout clamped to what is left of the wait. */
async function ping({ port, timeoutMs }: { port: DesktopOpenPort; timeoutMs: number }): Promise<PingVerdict> {
  return pingVerdict({ answer: await port.transport({ request: { kind: "ping" }, timeoutMs }) });
}

/**
 * Ping a just-launched app until it answers `pong`, a failure the wait cannot repair, or the wait runs out, each
 * pause and each ping's timeout clamped to the time left so the bound is a real one.
 *
 * @returns the last verdict, which is still a retry when the wait ran out
 */
async function awaitServing({ port }: { port: DesktopOpenPort }): Promise<PingVerdict> {
  const deadlineMs = port.nowMs() + DESKTOP_OPEN_WAIT_MS;
  let verdict = await ping({ port, timeoutMs: DESKTOP_OPEN_PING_TIMEOUT_MS });
  while (verdict.kind === "retry") {
    const beforePause = deadlineMs - port.nowMs();
    if (beforePause <= 0) {
      return verdict;
    }
    await port.pause({ ms: Math.min(DESKTOP_OPEN_POLL_MS, beforePause) });
    const left = deadlineMs - port.nowMs();
    if (left <= 0) {
      return verdict;
    }
    verdict = await ping({ port, timeoutMs: Math.min(DESKTOP_OPEN_PING_TIMEOUT_MS, left) });
  }
  return verdict;
}

/**
 * Open the installed app, or leave a running one alone, and judge whether it serves sessions.
 *
 * @param port the machine this runs on
 * @returns how the run ended
 */
export async function openDesktop({ port }: { port: DesktopOpenPort }): Promise<DesktopOpenOutcome> {
  if (!port.exists({ path: INSTALLED_BUNDLE })) {
    return { kind: "not-installed" };
  }
  const ps = port.run({ args: PS_ARGS, command: PS });
  if (ps.isErr()) {
    return { kind: "inspection-failed", message: ps.error.message };
  }
  const runningPids = installedOwnerAppPids({ ps: ps.value });
  if (runningPids.length > 0) {
    const answered = await ping({ port, timeoutMs: DESKTOP_OPEN_PING_TIMEOUT_MS });
    const verdict = attributeServing({ installedPids: runningPids, verdict: answered });
    if (verdict.kind === "serving") {
      return { appPid: verdict.appPid, kind: "already-running-serving" };
    }
    return { kind: "already-running-not-serving", message: verdict.message };
  }
  const opened = port.run({ args: ["-g", INSTALLED_BUNDLE], command: "/usr/bin/open" });
  if (opened.isErr()) {
    return { kind: "open-failed", message: opened.error.message };
  }
  const answered = await awaitServing({ port });
  if (answered.kind !== "serving") {
    return { kind: "launched-not-serving", message: answered.message };
  }
  const after = port.run({ args: PS_ARGS, command: PS });
  if (after.isErr()) {
    return {
      kind: "launched-not-serving",
      message: `pid ${String(answered.appPid)} answered, and which app it is could not be read — ${after.error.message}`,
    };
  }
  const verdict = attributeServing({ installedPids: installedOwnerAppPids({ ps: after.value }), verdict: answered });
  if (verdict.kind === "serving") {
    return { appPid: verdict.appPid, kind: "launched-serving" };
  }
  return { kind: "launched-not-serving", message: verdict.message };
}

/**
 * The exit code an outcome maps to: 0 when the app serves sessions, 3 when it is not installed, 1 otherwise.
 *
 * @param outcome how the run ended
 * @returns the process exit code
 */
export function desktopOpenExit({ outcome }: { outcome: DesktopOpenOutcome }): number {
  switch (outcome.kind) {
    case "already-running-serving":
    case "launched-serving":
      return EXIT_OK;
    case "not-installed":
      return EXIT_EXPECTED_EMPTY;
    case "inspection-failed":
    case "already-running-not-serving":
    case "open-failed":
    case "launched-not-serving":
      return EXIT_ERROR;
    default: {
      const unhandled: never = outcome;
      return unhandled;
    }
  }
}

/**
 * Run the verb over a given machine.
 *
 * @param args the arguments after the verb
 * @param port the machine this runs on
 * @returns the process exit code
 */
export async function runDesktopOpenWith({
  args,
  port,
}: {
  args: readonly string[];
  port: DesktopOpenPort;
}): Promise<number> {
  const parsed = desktopOpenArgs({ args });
  if (parsed === undefined) {
    port.error({ line: DESKTOP_OPEN_USAGE });
    return EXIT_USAGE;
  }
  if (parsed.help) {
    port.out({ line: DESKTOP_OPEN_USAGE });
    return EXIT_OK;
  }
  const outcome = await openDesktop({ port });
  const exit = desktopOpenExit({ outcome });
  const line = renderDesktopOpenOutcome({ outcome });
  if (exit === EXIT_OK) {
    port.out({ line });
  } else {
    port.error({ line });
  }
  return exit;
}

/**
 * The port over this machine: the install's program runner, filesystem check, pause and clock, the app's real session
 * socket, and the logger.
 *
 * @returns the port the verb runs on
 */
function machinePort(): DesktopOpenPort {
  const seams = machineSeams();
  return {
    error: ({ line }) => {
      logger.error({ msg: line });
    },
    exists: seams.exists,
    nowMs: seams.nowMs,
    out: seams.out,
    pause: seams.pause,
    run: seams.run,
    transport: socketAppTransport({ root: APP_SOCKET_ROOT }),
  };
}

/**
 * Run the verb.
 *
 * @param argv the whole process argv
 * @returns the process exit code — 0 when the app serves sessions, 3 when it is not installed, 2 for arguments it
 *   does not take, 1 otherwise
 */
export async function runDesktopOpen(argv: readonly string[]): Promise<number> {
  return runDesktopOpenWith({ args: argv.slice(VERB_ARG_OFFSET), port: machinePort() });
}

export const desktopOpenCommand = defineCommand({ run: runDesktopOpen });
