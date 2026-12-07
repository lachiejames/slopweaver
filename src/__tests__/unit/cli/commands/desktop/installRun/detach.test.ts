/**
 * `desktop install` from a session the desktop app hosts: the live-call refusal reaches the caller, the install is
 * handed to a child that cannot detach again, and exactly one of the two ways to install runs. The real process
 * boundary is `subprocess/cli/desktop/installDetach.test.ts`.
 */
import { describe, expect, it } from "vitest";

import {
  type DesktopInstallActions,
  type DesktopInstallDetachSeams,
  detachDesktopInstall,
  detachedDesktopInstallEnvironment,
  detachedInstallLine,
  executeDesktopInstall,
} from "../../../../../../cli/commands/desktop/installDetach.js";
import { type DesktopInstallError, DesktopInstallErrors } from "../../../../../../desktop/errors.js";
import { err, ok, type Result, unwrap, unwrapErr } from "../../../../../../lib/result.js";

const ROOT = "/Users/acme/dev/slopweaver";
const APP_SUPPORT = "/Users/acme/Library/Application Support/Slopweaver";
const LOG = `${APP_SUPPORT}/updates/desktop-install-2026-12-07t02-30-15-123z-4242.log`;

interface Launch {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly logPath: string;
}

/** Seams recording every effect, each answering as `answers` says. */
function recordingSeams({
  call = ok(undefined),
  folder = ok(undefined),
  launched = ok(undefined),
}: {
  call?: Result<void, DesktopInstallError>;
  folder?: Result<void, DesktopInstallError>;
  launched?: Result<void, DesktopInstallError>;
} = {}): { seams: DesktopInstallDetachSeams; effects: string[]; launches: Launch[] } {
  const effects: string[] = [];
  const launches: Launch[] = [];
  const seams: DesktopInstallDetachSeams = {
    appSupport: APP_SUPPORT,
    launch: (launch) => {
      effects.push("launch");
      launches.push(launch);
      return launched;
    },
    makeDirectory: ({ path }) => {
      effects.push(`mkdir ${path}`);
      return folder;
    },
    nonce: "4242",
    nowIso: () => "2026-12-07T02:30:15.123Z",
    refuseDuringCall: ({ home }) => {
      effects.push(`call ${home}`);
      return call;
    },
    runningRoot: () => ROOT,
    codeRoot: () => ROOT,
  };
  return { effects, launches, seams };
}

describe("detachedDesktopInstallEnvironment", () => {
  it("removes only the app's session key, pins the running code, and leaves the caller's environment as it was", () => {
    const env = { PATH: "/usr/bin", SLOPWEAVER_APP_SESSION_ID: "3a049964", SLOPWEAVER_HOME: "/h" };
    expect(detachedDesktopInstallEnvironment({ codeRoot: ROOT, env })).toEqual({
      PATH: "/usr/bin",
      SLOPWEAVER_CLI_DIR: ROOT,
      SLOPWEAVER_HOME: "/h",
    });
    expect(env).toEqual({ PATH: "/usr/bin", SLOPWEAVER_APP_SESSION_ID: "3a049964", SLOPWEAVER_HOME: "/h" });
  });

  it("overrides an inherited code directory, so the child cannot run another checkout's install", () => {
    const env = { SLOPWEAVER_CLI_DIR: "/elsewhere" };
    expect(detachedDesktopInstallEnvironment({ codeRoot: ROOT, env })["SLOPWEAVER_CLI_DIR"]).toBe(ROOT);
  });
});

describe("detachDesktopInstall", () => {
  it("launches this checkout's install outside the caller, its output in a fresh log beside the update logs", () => {
    const { effects, launches, seams } = recordingSeams();
    const env = { SLOPWEAVER_APP_SESSION_ID: "3a049964" };
    expect(unwrap(detachDesktopInstall({ env, home: "/h", seams }))).toEqual({ logPath: LOG });
    expect(effects).toEqual(["call /h", `mkdir ${APP_SUPPORT}/updates`, "launch"]);
    expect(launches).toEqual([
      {
        argv: [`${ROOT}/bin/slopweaver`, "desktop", "install", "--home", "/h"],
        cwd: ROOT,
        env: { SLOPWEAVER_CLI_DIR: ROOT },
        logPath: LOG,
      },
    ]);
  });

  it("runs the running code's launcher from the checkout the caller stands in, when the two differ", () => {
    // `SLOPWEAVER_CLI_DIR=/repo/A /repo/A/bin/slopweaver desktop install` from `/repo/B`: A's code builds B's app.
    const { launches, seams } = recordingSeams();
    const twoRoots = { ...seams, codeRoot: () => "/repo/A", runningRoot: () => "/repo/B" };
    unwrap(detachDesktopInstall({ env: { SLOPWEAVER_APP_SESSION_ID: "a" }, home: "/h", seams: twoRoots }));
    expect(launches.map(({ argv, cwd, env }) => ({ argv, cwd, env }))).toEqual([
      {
        argv: ["/repo/A/bin/slopweaver", "desktop", "install", "--home", "/h"],
        cwd: "/repo/B",
        env: { SLOPWEAVER_CLI_DIR: "/repo/A" },
      },
    ]);
  });

  it("refuses a live call in the seat that asked, before any folder or launch", () => {
    const refusal = DesktopInstallErrors.callLive({ calls: 1, staged: undefined });
    const { effects, seams } = recordingSeams({ call: err(refusal) });
    const refused = detachDesktopInstall({ env: { SLOPWEAVER_APP_SESSION_ID: "a" }, home: "/h", seams });
    expect(unwrapErr(refused)).toEqual(refusal);
    expect(effects).toEqual(["call /h"]);
  });

  it("reports a lease it could not read in the seat too, launching nothing", () => {
    const unreadable = DesktopInstallErrors.stepFailed({
      command: "read the voice call leases at /h/x",
      detail: "EACCES",
    });
    const { effects, seams } = recordingSeams({ call: err(unreadable) });
    expect(unwrapErr(detachDesktopInstall({ env: {}, home: "/h", seams })).code).toBe("STEP_FAILED");
    expect(effects).toEqual(["call /h"]);
  });

  it("starts nothing when the log's folder cannot be made", () => {
    const failed = DesktopInstallErrors.detachedLaunchFailed({ detail: "EROFS", logPath: `${APP_SUPPORT}/updates` });
    const { effects, seams } = recordingSeams({ folder: err(failed) });
    expect(unwrapErr(detachDesktopInstall({ env: {}, home: "/h", seams })).code).toBe("DETACHED_LAUNCH_FAILED");
    expect(effects).toEqual(["call /h", `mkdir ${APP_SUPPORT}/updates`]);
  });

  it("passes a failed launch back to the caller", () => {
    const failed = DesktopInstallErrors.detachedLaunchFailed({ detail: "the launching shell exited 2", logPath: LOG });
    const { seams } = recordingSeams({ launched: err(failed) });
    expect(unwrapErr(detachDesktopInstall({ env: {}, home: "/h", seams })).message).toBe(
      "could not hand the install to a process outside this app-hosted session (the launching shell exited 2), so no " +
        `install started and the installed app was not touched; its output would have gone to ${LOG}`,
    );
  });
});

/** Actions recording which ran, each answering as given. */
function recordingActions({
  detached = ok({ logPath: LOG }),
  installed = ok(undefined),
}: {
  detached?: Result<{ readonly logPath: string }, DesktopInstallError>;
  installed?: Result<void, DesktopInstallError>;
} = {}): { actions: DesktopInstallActions; ran: string[] } {
  const ran: string[] = [];
  const actions: DesktopInstallActions = {
    detach: ({ home }) => {
      ran.push(`detach ${home}`);
      return detached;
    },
    install: async ({ home }) => {
      ran.push(`install ${home}`);
      return installed;
    },
  };
  return { actions, ran };
}

describe("executeDesktopInstall", () => {
  it("hands an app-hosted caller's install off and never installs in its process group", async () => {
    const { actions, ran } = recordingActions();
    const done = await executeDesktopInstall({ actions, env: { SLOPWEAVER_APP_SESSION_ID: "a" }, home: "/h" });
    expect(unwrap(done)).toEqual({ kind: "detached", logPath: LOG });
    expect(ran).toEqual(["detach /h"]);
  });

  it("installs in place for the detached child, which runs without the app's session key", async () => {
    const { actions, ran } = recordingActions();
    const done = await executeDesktopInstall({ actions, env: { SLOPWEAVER_CLI_DIR: ROOT }, home: "/h" });
    expect(unwrap(done)).toEqual({ kind: "installed" });
    expect(ran).toEqual(["install /h"]);
  });

  it("carries a refused hand-off back as the install's error", async () => {
    const refusal = DesktopInstallErrors.callLive({ calls: 2, staged: undefined });
    const { actions, ran } = recordingActions({ detached: err(refusal) });
    const done = await executeDesktopInstall({ actions, env: { SLOPWEAVER_APP_SESSION_ID: "a" }, home: "/h" });
    expect(unwrapErr(done).code).toBe("CALL_LIVE");
    expect(ran).toEqual(["detach /h"]);
  });
});

describe("detachedInstallLine", () => {
  it("names the log and what a finished install writes to it", () => {
    expect(detachedInstallLine({ logPath: LOG })).toBe(
      "detached: the install continues outside this app-hosted session, which the app ends when the install quits " +
        `it; it is done when this log reaches "installed:" and "opened:" — output: ${LOG}`,
    );
  });
});
