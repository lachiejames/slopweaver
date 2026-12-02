/**
 * `slopweaver desktop open` over a fake Mac: which programs it runs, how often it pings and pauses, the line it prints
 * and the exit it returns. The port is a plain object whose members record into arrays; nothing is mocked.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result } from "#lib/result.js";
import { DESKTOP_OPEN_USAGE } from "../../../../../cli/commands/desktop/desktopUsage.js";
import type { ProgramCall } from "../../../../../cli/commands/desktop/installSeams.js";
import { type DesktopOpenPort, runDesktopOpenWith } from "../../../../../cli/commands/desktop/openRun.js";
import { desktopManifest } from "../../../../../cli/manifests/desktop.js";
import { type DesktopInstallError, DesktopInstallErrors } from "../../../../../desktop/errors.js";
import { INSTALLED_BUNDLE } from "../../../../../desktop/installPlan.js";
import {
  DESKTOP_OPEN_PING_TIMEOUT_MS,
  DESKTOP_OPEN_POLL_MS,
  DESKTOP_OPEN_WAIT_MS,
} from "../../../../../desktop/openPlan.js";
import type { AppHarnessResponse } from "../../../../../sessionHarness/appProtocol.js";
import type { AppTransportFailure } from "../../../../../sessionHarness/appSocketTransport.js";

const EXECUTABLE = `${INSTALLED_BUNDLE}/Contents/MacOS/Slopweaver`;
const OPEN_CALL: ProgramCall = { args: ["-g", INSTALLED_BUNDLE], command: "/usr/bin/open" };
const PS_CALL: ProgramCall = { args: ["-axo", "pid=,command="], command: "/bin/ps" };

/** One ping answer, as the transport returns it. */
type Answer = Result<AppHarnessResponse, AppTransportFailure>;

const PONG: Answer = ok({ appPid: 7, kind: "pong", startedAtIso: "2026-12-02T09:00:00.000Z" });
const NO_SOCKET: Answer = err({ causeCode: "ENOENT", kind: "unreachable", message: "not serving (ENOENT)" });
const MISMATCH: Answer = err({ causeCode: "PROTOCOL_MISMATCH", kind: "unreachable", message: "rebuild the app" });

/** The fake Mac's mutable parts: its clock, what it holds, what it was asked and what it printed. */
interface FakeMac {
  nowMs: number;
  installed: boolean;
  /** What the first `ps` prints, or why it failed. */
  ps: Result<string, DesktopInstallError>;
  /** What every later `ps` prints: the read after a launch's pong, checking which app answered. */
  psAfter: Result<string, DesktopInstallError>;
  /** What `open` returns. */
  open: Result<string, DesktopInstallError>;
  /** The answers to successive pings; the last one repeats. */
  readonly answers: readonly Answer[];
  /** How long each ping takes on the fake clock. */
  readonly pingCostMs: number;
  readonly runs: ProgramCall[];
  readonly pings: number[];
  readonly pauses: number[];
  readonly out: string[];
  readonly error: string[];
}

/**
 * A Mac with the app installed and not running, `open` succeeding, the socket answering pong at once, and the
 * installed app listed as the pong's pid once it has been launched.
 */
function macWith(over: Partial<FakeMac> = {}): FakeMac {
  return {
    answers: [PONG],
    error: [],
    installed: true,
    nowMs: 1_000_000,
    open: ok(""),
    out: [],
    pauses: [],
    pingCostMs: 0,
    pings: [],
    ps: ok(""),
    psAfter: ok(`  7 ${EXECUTABLE}\n`),
    runs: [],
    ...over,
  };
}

/** The port over a fake Mac. */
function portOf({ mac }: { mac: FakeMac }): DesktopOpenPort {
  return {
    error: ({ line }) => {
      mac.error.push(line);
    },
    exists: ({ path }) => path === INSTALLED_BUNDLE && mac.installed,
    nowMs: () => mac.nowMs,
    out: ({ line }) => {
      mac.out.push(line);
    },
    pause: async ({ ms }) => {
      mac.pauses.push(ms);
      mac.nowMs += ms;
      await Promise.resolve();
    },
    run: (call) => {
      const earlierPs = mac.runs.some((earlier) => earlier.command === "/bin/ps");
      mac.runs.push(call);
      if (call.command !== "/bin/ps") {
        return mac.open;
      }
      if (earlierPs) {
        return mac.psAfter;
      }
      return mac.ps;
    },
    transport: async ({ request, timeoutMs }) => {
      expect(request).toEqual({ kind: "ping" });
      mac.pings.push(timeoutMs);
      // A ping never outlasts its own timeout, exactly as the socket transport settles at it.
      mac.nowMs += Math.min(mac.pingCostMs, timeoutMs);
      await Promise.resolve();
      return mac.answers[Math.min(mac.pings.length, mac.answers.length) - 1]!;
    },
  };
}

/** Run the verb over a fake Mac. */
async function run({ mac, args = [] }: { mac: FakeMac; args?: readonly string[] }): Promise<number> {
  return runDesktopOpenWith({ args, port: portOf({ mac }) });
}

describe("desktop open, nothing to launch", () => {
  it("says the app is not installed and touches nothing else, exiting 3", async () => {
    const mac = macWith({ installed: false });
    expect(await run({ mac })).toBe(3);
    expect([mac.runs, mac.pings, mac.pauses, mac.out]).toEqual([[], [], [], []]);
    expect(mac.error).toEqual([`desktop open: ${INSTALLED_BUNDLE} is not installed, so nothing was opened`]);
  });

  it("leaves a running owner's copy alone, pinging it once, exiting 0 when it is the copy that answers", async () => {
    const mac = macWith({ ps: ok(`  7 ${EXECUTABLE}\n`) });
    expect(await run({ mac })).toBe(0);
    expect([mac.runs, mac.pings, mac.pauses]).toEqual([[PS_CALL], [DESKTOP_OPEN_PING_TIMEOUT_MS], []]);
    expect(mac.out).toEqual([
      `desktop open: ${INSTALLED_BUNDLE} is already running and serving sessions (pid 7); it was left alone`,
    ]);
  });

  it("never claims a running copy serves when another copy's pid answered the shared socket, exiting 1", async () => {
    const mac = macWith({ ps: ok(`  42 ${EXECUTABLE}\n`) });
    expect(await run({ mac })).toBe(1);
    expect([mac.runs, mac.out]).toEqual([[PS_CALL], []]);
    expect(mac.error).toEqual([
      `desktop open: ${INSTALLED_BUNDLE} is already running and was left alone, but the session socket is ` +
        `answered by pid 7, which is not ${INSTALLED_BUNDLE}`,
    ]);
  });

  it("says a running copy that does not serve was left alone, never waiting on it, exiting 1", async () => {
    const mac = macWith({ answers: [NO_SOCKET], ps: ok(`  42 ${EXECUTABLE}\n`) });
    expect(await run({ mac })).toBe(1);
    expect([mac.runs, mac.pings, mac.pauses, mac.out]).toEqual([[PS_CALL], [DESKTOP_OPEN_PING_TIMEOUT_MS], [], []]);
    expect(mac.error).toEqual([
      `desktop open: ${INSTALLED_BUNDLE} is already running and was left alone, but not serving (ENOENT)`,
    ]);
  });

  it("opens nothing when it cannot read the process list, exiting 1", async () => {
    const mac = macWith({ ps: err(DesktopInstallErrors.stepFailed({ command: "/bin/ps", detail: "denied" })) });
    expect(await run({ mac })).toBe(1);
    expect([mac.runs, mac.pings]).toEqual([[PS_CALL], []]);
    expect(mac.error).toEqual([
      "desktop open: could not read which processes are running, so nothing was opened — " +
        DesktopInstallErrors.stepFailed({ command: "/bin/ps", detail: "denied" }).message,
    ]);
  });
});

describe("desktop open, launching", () => {
  it("opens the installed bundle in the background with no checkout, exiting 0 once it answers pong", async () => {
    const mac = macWith();
    expect(await run({ mac })).toBe(0);
    expect([mac.runs, mac.pings, mac.pauses]).toEqual([
      [PS_CALL, OPEN_CALL, PS_CALL],
      [DESKTOP_OPEN_PING_TIMEOUT_MS],
      [],
    ]);
    expect(mac.out).toEqual([`desktop open: opened ${INSTALLED_BUNDLE}; it is serving sessions (pid 7)`]);
  });

  it("launches when only a desktop e2e test instance of the bundle is running", async () => {
    const mac = macWith({ ps: ok(`  42 ${EXECUTABLE} --slopweaver-desktop-e2e=/tmp/walk\n`) });
    expect(await run({ mac })).toBe(0);
    expect(mac.runs).toEqual([PS_CALL, OPEN_CALL, PS_CALL]);
  });

  it("never claims the launched app serves when the pong came from a pid that is not it, exiting 1", async () => {
    const mac = macWith({
      psAfter: ok(`  7 /tmp/build/Slopweaver.app/Contents/MacOS/Slopweaver\n  8 ${EXECUTABLE}\n`),
    });
    expect(await run({ mac })).toBe(1);
    expect(mac.error).toEqual([
      `desktop open: opened ${INSTALLED_BUNDLE}, but the session socket is answered by pid 7, which is not ${INSTALLED_BUNDLE}`,
    ]);
  });

  it("claims nothing when it cannot read which app answered, exiting 1", async () => {
    const failure = DesktopInstallErrors.stepFailed({ command: "/bin/ps", detail: "denied" });
    const mac = macWith({ psAfter: err(failure) });
    expect(await run({ mac })).toBe(1);
    expect(mac.error).toEqual([
      `desktop open: opened ${INSTALLED_BUNDLE}, but pid 7 answered, and which app it is could not be read — ${failure.message}`,
    ]);
  });

  it("asks again every poll while the app starts, then reports it serving", async () => {
    const mac = macWith({ answers: [NO_SOCKET, NO_SOCKET, PONG] });
    expect(await run({ mac })).toBe(0);
    expect([mac.pings.length, mac.pauses]).toEqual([3, [DESKTOP_OPEN_POLL_MS, DESKTOP_OPEN_POLL_MS]]);
  });

  it("gives up when the wait runs out, printing the last transport words, exiting 1", async () => {
    const mac = macWith({ answers: [NO_SOCKET] });
    const startMs = mac.nowMs;
    expect(await run({ mac })).toBe(1);
    expect(mac.nowMs - startMs).toBe(DESKTOP_OPEN_WAIT_MS);
    expect(mac.pauses.length).toBe(DESKTOP_OPEN_WAIT_MS / DESKTOP_OPEN_POLL_MS);
    expect(mac.error).toEqual([`desktop open: opened ${INSTALLED_BUNDLE}, but not serving (ENOENT)`]);
  });

  it("clamps the last pause and ping to what is left of the wait, so a slow socket cannot stretch it", async () => {
    const mac = macWith({ answers: [NO_SOCKET], pingCostMs: 700 });
    const startMs = mac.nowMs;
    expect(await run({ mac })).toBe(1);
    expect(mac.nowMs - startMs).toBe(DESKTOP_OPEN_WAIT_MS);
    expect(mac.pings.every((timeoutMs) => timeoutMs <= DESKTOP_OPEN_PING_TIMEOUT_MS)).toBe(true);
    expect(mac.pauses.every((ms) => ms > 0 && ms <= DESKTOP_OPEN_POLL_MS)).toBe(true);
  });

  it("stops at once on another protocol version, printing its words unchanged, exiting 1", async () => {
    const mac = macWith({ answers: [MISMATCH] });
    expect(await run({ mac })).toBe(1);
    expect([mac.pings.length, mac.pauses]).toEqual([1, []]);
    expect(mac.error).toEqual([`desktop open: opened ${INSTALLED_BUNDLE}, but rebuild the app`]);
  });

  it("says why open failed and pings nothing, exiting 1", async () => {
    const failure = DesktopInstallErrors.stepFailed({ command: "/usr/bin/open", detail: "no such app" });
    const mac = macWith({ open: err(failure) });
    expect(await run({ mac })).toBe(1);
    expect([mac.runs, mac.pings]).toEqual([[PS_CALL, OPEN_CALL], []]);
    expect(mac.error).toEqual([`desktop open: could not open ${INSTALLED_BUNDLE} — ${failure.message}`]);
  });
});

describe("desktop open, arguments", () => {
  it("prints its usage for --help, touching nothing", async () => {
    const mac = macWith();
    expect(await run({ args: ["--help"], mac })).toBe(0);
    expect([mac.out, mac.runs, mac.pings]).toEqual([[DESKTOP_OPEN_USAGE], [], []]);
  });

  it("refuses an argument it does not take before touching anything, exiting 2", async () => {
    const mac = macWith();
    expect(await run({ args: ["--home", "/h"], mac })).toBe(2);
    expect([mac.error, mac.runs, mac.pings]).toEqual([[DESKTOP_OPEN_USAGE], [], []]);
  });

  it("is a local-state verb whose manifest quotes this usage", () => {
    const meta = desktopManifest["open"]!.meta;
    expect([meta.effect, meta.usage, meta.doorRouted]).toEqual(["local-state", DESKTOP_OPEN_USAGE, false]);
  });
});
